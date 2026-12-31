import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema, type ClientCapabilities, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { authoringConfig } from '../mcp/task-authoring-api.js';

const folder = await mkdtemp(join(tmpdir(), 'mechanic-authoring-'));
const token = 'fake-key-for-this-test-only';
const file = join(folder, 'token');
const topic = 'shopify/orders/paid';
const task = {
  name: 'Notify shipping',
  script: '{% if order.total_price == "200.00" %}{% action "email" %}{}{% endaction %}{% endif %}',
  subscriptions: [topic], subscriptions_template: topic, options: {},
  preview_event_definitions: [
    { description: 'Qualifies', event_attributes: { topic, data: { total_price: '200.00' } }, expected_actions: { email: { count: 1 } } },
    { description: 'Below', event_attributes: { topic, source: 'api', data: { total_price: '1.00' } }, expected_actions: {} },
  ],
};
const shop = 'example.myshopify.com';
const id = '217acc80-3317-4950-a8c5-6747806641dd';
const other = 'c0e74622-aff8-4098-ab04-b4305cacd47b';
const normalized = { ...task, shopify_api_version: '2026-10', tags: [], docs: null };
const receipt = 'fake-review-receipt';
const checks = [0, 1].map(definition_index => ({ status: 'passed', definition_index, event_topic: topic }));
const preview = {
  status: 'passed', expectations: checks,
  summary: { events: 2, task_runs: 2, action_runs: 1, failed_task_runs: 0, failed_action_runs: 0 },
  errors: {}, diagnostics: [{ code: 'shop_check_email', severity: 'info', message: 'Confirm recipients.' }], permissions: { required_by_preview: ['read_orders'] },
};
const review = { shop, task: normalized, task_id: null, before: null, preview };
const checked = { ...review, review_token: receipt };
const update = { ...checked, task_id: id, before: { ...normalized, name: 'Previous' } };
const saved = { shop, task_id: id, status: 'saved', enabled_at_save: false };
let nextPreview: Record<string, unknown> = checked;
let nextSave: Record<string, unknown> = saved;
let verifiedShop = shop;
let fail: [string, number] | undefined;
let verified = false;
let calls = 0;
let verifications = 0;
let saves = 0;

// Exercise HTTP against a synthetic stand-in only. Every call must be
// immediately preceded by verification of the same credential and shop.
const api = http.createServer(async (req, res) => {
  assert.equal(req.headers['x-mechanic-shop-domain'], shop);
  assert.equal(req.headers.authorization, 'Bearer ' + token);
  const buffers = [];
  for await (const chunk of req) buffers.push(chunk);
  const body = buffers.length ? JSON.parse(Buffer.concat(buffers).toString()) : null;
  const send = (data: unknown, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  const error = (code: number) => {
    if (code === 429) res.setHeader('Retry-After', '31');
    if (code === 302) res.setHeader('Location', '/unexpected-redirect');
    return send({ message: 'private text ' + token + receipt }, code);
  };
  if (req.url === '/v1/auth/verify') {
    assert.equal(req.method, 'GET');
    verifications++;
    if (fail?.[0] === 'verify') return error(fail[1]);
    verified = verifiedShop === shop;
    return send({ shop: { shopify_domain: verifiedShop } });
  }
  assert(verified);
  verified = false;
  calls++;
  assert.equal(req.method, 'POST');
  const target = body.task_id ? { task_id: id } : {};
  switch (req.url) {
    case '/v1/task_authoring/preview':
      assert.deepEqual(body, { task, ...target });
      if (fail?.[0] === 'preview') return error(fail[1]);
      return send(nextPreview);
    case '/v1/task_authoring/save':
      saves++;
      assert.deepEqual(body, { task: normalized, ...target, review_token: receipt });
      if (fail?.[0] === 'save') return error(fail[1]);
      return send(nextSave);
    default: throw new Error('Unexpected route ' + req.url);
  }
});

try {
  await writeFile(file, ' ' + token + '\n', { mode: 0o600 });
  await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve));
  const address = api.address();
  assert(address && typeof address === 'object');
  const env = { MECHANIC_TASK_AUTHORING: 'staging', MECHANIC_API_TOKEN_FILE: file, MECHANIC_SHOP_DOMAIN: shop };
  assert.equal(authoringConfig({}), undefined);
  assert.equal(authoringConfig({ ...env, MECHANIC_TASK_AUTHORING: '' }), undefined);
  for (const url of ['https://api.mechanic.dev', 'https://api-staging.mechanic.dev/path', 'http://127.0.0.1:4380', 'https://api-staging.mechanic.dev@other.site']) {
    assert.throws(() => authoringConfig({ ...env, MECHANIC_API_URL: url }));
  }
  for (const shop of ['', 'other.example.com', 'bad.name.myshopify.com', 'shop.myshopify.com/', 'shop.myshopify.com\n']) {
    assert.throws(() => authoringConfig({ ...env, MECHANIC_SHOP_DOMAIN: shop }));
  }
  assert.throws(() => authoringConfig({ ...env, MECHANIC_TASK_AUTHORING: 'production' }));
  assert.throws(() => authoringConfig({ ...env, MECHANIC_API_TOKEN_FILE: 'relative' }));

  // Inject a test-only transport in the child process before the real MCP server
  // loads. The production transport has no hostname or test override.
  const preload = join(folder, 'loopback.mjs');
  await writeFile(preload, `
    const localFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      const parsed = new URL(url);
      if (parsed.origin !== 'https://api-staging.mechanic.dev' || options.redirect !== 'error') throw Error('Unexpected destination');
      return localFetch('http://127.0.0.1:${address.port}' + parsed.pathname, options);
    };
  `);
  let reply: ElicitResult = { action: 'decline' };
  let prompts = 0;
  let duringPrompt: (() => Promise<void>) | undefined;
  const clean = (text: string) => {
    assert(!text.includes(token) && !text.includes(receipt) && !text.includes('review_token') && !text.includes('private text'));
  };
  const run = async (capabilities: ClientCapabilities, test: (client: Client) => Promise<void>, enabled = true) => {
    const client = new Client({ name: 'test', version: '1' }, { capabilities });
    if (capabilities.elicitation) client.setRequestHandler(ElicitRequestSchema, async req => {
      prompts++;
      const message = req.params.message;
      clean(message);
      for (const fragment of [shop, task.name, 'disabled', 'read_orders', 'email', topic, 'Before enabling — Confirm recipients.',
        'preview_event_definitions', 'order.total_price', normalized.shopify_api_version]) {
        assert(message.includes(fragment), 'Missing confirmation context ' + fragment);
      }
      if (nextPreview === update) assert(message.includes(id) && message.includes('Previous'));
      if (duringPrompt) await duringPrompt();
      return reply;
    });
    const transport = new StdioClientTransport({
      command: process.execPath, args: ['--import', preload, 'dist/index.js'], env: { ...(enabled ? env : {}), MECHANIC_OFFLINE: '1' }, stderr: 'pipe',
    });
    let log = '';
    transport.stderr?.on('data', chunk => log += chunk);
    try {
      await client.connect(transport);
      await test(client);
    } finally {
      await client.close();
      clean(log);
    }
  };
  const call = async (client: Client, name: string, args: Record<string, unknown>) => {
    const response = await client.callTool({ name, arguments: args });
    clean(JSON.stringify(response));
    return response;
  };
  const check = (client: Client, args = {}) => call(client, 'preview_task', { task, ...args });
  const save = (client: Client, args = {}) => call(client, 'save_task_disabled', { task: normalized, ...args });
  await run({}, async client => {
    const { tools } = await client.listTools();
    assert(tools.some(tool => tool.name === 'search_docs'));
    assert(!tools.some(tool => ['preview_task', 'save_task_disabled'].includes(tool.name)));
  }, false);
  await run({ elicitation: { form: {} } }, async client => {
    const { tools } = await client.listTools();
    assert(!tools.some(t => /task_draft|proposal/.test(t.name)));
    const authoring = tools.filter(t => ['preview_task', 'save_task_disabled'].includes(t.name));
    assert.equal(authoring.length, 2);
    for (const tool of authoring) {
      assert.equal(tool.inputSchema.$schema, 'https://json-schema.org/draft/2020-12/schema');
      assert.deepEqual(tool.inputSchema.required, ['task']);
      assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}).sort(), ['task', 'task_id']);
      assert(JSON.stringify(tool.inputSchema).includes('expected_actions'));
      clean(JSON.stringify(tool));
    }
    const { expected_actions, ...without } = task.preview_event_definitions[0];
    assert((await check(client, { task: { ...task, preview_event_definitions: [without] } })).isError);
    assert((await check(client, { task_id: '../other' })).isError);
    assert((await check(client, { task: { ...task, enabled: true } })).isError);
    assert((await save(client)).isError);
    await chmod(file, 0o644);
    assert((await check(client)).isError);
    await chmod(file, 0o600);
    assert.equal(verifications, 0);
    verifiedShop = 'other.myshopify.com';
    assert((await check(client)).isError);
    verifiedShop = shop;
    fail = ['verify', 429];
    assert.match(JSON.stringify((await check(client)).content), /31 seconds/);
    assert.equal(calls, 0);
    for (const status of [400, 401, 404, 429, 302]) {
      fail = ['preview', status];
      const response = await check(client);
      assert(response.isError);
      if (status !== 302) assert(JSON.stringify(response.content).includes('HTTP ' + status));
    }
    fail = undefined;
    assert.equal(calls, 5);
    assert.deepEqual((await check(client)).structuredContent, review);
    // Even unsuccessful edits consume a previously valid receipt.
    assert((await check(client, { task: {} })).isError);
    assert((await save(client)).isError);
    for (const changes of [{ task }, { task_id: id }, { approve: true }, { task: { ...normalized, tags: ['edit'] } }]) {
      assert(!(await check(client)).isError);
      assert((await save(client, changes)).isError);
      assert((await save(client)).isError);
    }
    for (nextPreview of [
      { ...checked, task_id: id }, { ...checked, shop: 'other.myshopify.com' },
      { ...checked, review_token: null }, { ...checked, task: { ...normalized, docs: token } },
      { ...checked, task: { ...normalized, docs: receipt } },
      { ...checked, preview: { ...preview, expectations: [checks[0], checks[0]] } },
      { ...checked, preview: { ...preview, expectations: [checks[0]] } },
      {
        ...checked,
        task: { ...normalized, preview_event_definitions: [task.preview_event_definitions[0]] },
        preview: { ...preview, expectations: [checks[0]] },
      },
      { ...checked, preview: { ...preview, expectations: [{ ...checks[0], status: 'failed' }, checks[1]] } },
    ]) {
      assert((await check(client)).isError);
      assert((await save(client)).isError);
    }
    for (const status of ['failed', 'invalid']) {
      const failed = { ...review, preview: { ...preview, status, expectations: null, errors: { script: ['fix this'] } } };
      nextPreview = { ...failed, review_token: null };
      assert.deepEqual((await check(client)).structuredContent, failed);
      assert((await save(client)).isError);
    }
    assert.equal(prompts, 0);
    nextPreview = checked;
    for (reply of [{ action: 'decline' }, { action: 'cancel' }, { action: 'accept', content: { approve: false } }] as ElicitResult[]) {
      await check(client);
      assert((await save(client)).isError);
      assert((await save(client)).isError);
    }
    assert.equal(prompts, 3);
    reply = { action: 'accept', content: { approve: true } };
    await check(client);
    duringPrompt = async () => { verifiedShop = 'elsewhere.myshopify.com'; };
    assert((await save(client)).isError);
    verifiedShop = shop;
    await check(client);
    duringPrompt = async () => { await check(client, { task: {} }); };
    assert((await save(client)).isError);
    duringPrompt = undefined;
    assert.equal(saves, 0);
    assert.equal(prompts, 5);
    for (const [status, pattern] of [[409, /Refresh/], [422, /saved task limit.*team@usemechanic.com/], [429, /31 seconds/]] as const) {
      await check(client);
      fail = ['save', status];
      const attempts: number = saves;
      const response = await save(client);
      assert(response.isError);
      assert.match(JSON.stringify(response.content), pattern);
      assert((await save(client)).isError);
      assert.equal(saves, attempts + 1);
      fail = undefined;
    }
    await check(client);
    assert.deepEqual((await save(client)).structuredContent, saved);
    assert((await save(client)).isError);
    nextPreview = update;
    for (nextSave of [{ ...saved, enabled_at_save: true }, { ...saved, task_id: other }, { ...saved, review_token: receipt }]) {
      await check(client, { task_id: id });
      assert((await save(client, { task_id: id })).isError);
    }
    nextSave = saved;
    await check(client, { task_id: id });
    assert.deepEqual((await save(client, { task_id: id })).structuredContent, saved);
    nextPreview = checked;
    await check(client);
  });
  for (const capabilities of [{}, { elicitation: { url: {} } }]) {
    await run(capabilities, async client => {
      const attempts: number = saves;
      assert((await save(client)).isError);
      await check(client);
      const response = await save(client);
      assert(response.isError);
      assert.match(JSON.stringify(response.content), /Ask Mechanic/);
      assert.equal(saves, attempts);
    });
  }
  await run({ elicitation: {} }, async client => {
    await check(client);
    assert.deepEqual((await save(client)).structuredContent, saved);
    await writeFile(file, '\n');
    assert((await check(client)).isError);
    assert.equal(verifications, calls + 3);
  });
  console.log('Task authoring stdio smoke passed.');
} finally {
  api.close();
  await rm(folder, { recursive: true, force: true });
}
