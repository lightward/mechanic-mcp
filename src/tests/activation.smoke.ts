import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema, type ClientCapabilities, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { authoringConfig } from '../mcp/task-authoring-api.js';

const shop = 'example.myshopify.com';
const id = 'affb0883-b438-4295-a12b-285fa51f029a';
const otherId = 'd05b998f-9aa6-44bf-8e96-11116c889132';
const credential = 'synthetic-staging-key';
const privateReview = {
  name: 'Private synthetic resource', version: 'reviewed-version-82',
  definition: { title: 'Synthetic private details', setting: { enabled: false } },
  warnings: ['A private warning for the reviewer', 'Review all synthetic settings'],
};
const operations = [
  ['enable', 'task', true], ['disable', 'task', false],
  ['publish', 'form', true], ['unpublish', 'form', false],
  ['activate', 'function', true], ['deactivate', 'function', false],
] as const;
const names = operations.map(([action, kind]) => action + '_' + kind);
let target = { id, action: 'enable', kind: 'task' };
let active = true;
let expectedShop = shop;
let review: Record<string, unknown> = {};
let outcome: Record<string, unknown> = {};
let reviewStatus = 200;
let confirmStatus = 200;
let verifies = 0;
let reviews = 0;
let prompts = 0;
let confirms = 0;
let verified = false;
let receipt = '';

// This API accepts exactly the reviewed target and a fresh activation receipt.
// It has no authoring or activation side effects.
const api = http.createServer(async (req, res) => {
  assert.equal(req.headers.authorization, 'Bearer ' + credential);
  assert.equal(req.headers['x-mechanic-shop-domain'], shop);
  const send = (body: unknown, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Retry-After': '28' });
    res.end(JSON.stringify(status === 200 ? body : { message: credential + receipt }));
  };
  if (req.url === '/v1/auth/verify') {
    assert.equal(req.method, 'GET');
    verifies++;
    verified = expectedShop === shop;
    return send({ shop: { shopify_domain: expectedShop } });
  }
  assert(verified);
  verified = false;
  assert.equal(req.method, 'POST');
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (req.url === '/v1/activation/review') {
    assert.deepEqual(body, target);
    receipt = 'synthetic-live-proof-' + ++reviews;
    return send({ shop, ...target, ...privateReview, review_token: receipt, ...review }, reviewStatus);
  }
  assert.equal(req.url, '/v1/activation/confirm');
  assert(receipt);
  assert.deepEqual(body, { ...target, review_token: receipt });
  confirms++;
  send({ shop, ...target, active, status: 'confirmed', ...outcome }, confirmStatus);
  receipt = '';
});

const folder = await mkdtemp(join(tmpdir(), 'mechanic-live-smoke-'));
const file = join(folder, 'synthetic');
const preload = join(folder, 'loopback.mjs');
const authoring = { MECHANIC_TASK_AUTHORING: 'staging', MECHANIC_SHOP_DOMAIN: shop, MECHANIC_API_TOKEN_FILE: file };
const live = { ...authoring, MECHANIC_ACTIVATION: 'staging' };
function clean(text: string, human = false) {
  // The SDK can name an unexpected argument in a validation error. Its
  // value and every privileged field must stay out of the client result.
  for (const secret of [credential, 'synthetic-live-proof-', 'cross-channel-proof', '"review_token":']) assert(!text.includes(secret));
  if (!human) {
    for (const field of [privateReview.name, privateReview.version, ...privateReview.warnings, privateReview.definition.title]) {
      assert(!text.includes(field));
    }
  }
}

let reply: ElicitResult = { action: 'accept', content: { approve: true } };
let duringPrompt: (() => Promise<void>) | undefined;
async function run(capabilities: ClientCapabilities, test: (client: Client) => Promise<void>, env = live as Record<string, string>) {
  const client = new Client({ name: 'activation-test', version: '1' }, { capabilities });
  if (capabilities.elicitation?.form) client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
    prompts++;
    clean(JSON.stringify(params), true);
    assert(params.mode !== 'url');
    const title = target.action.toUpperCase() + ' ' + target.kind + ' ' + id + ' on ' + shop;
    assert.equal(params.message.split('\n', 1)[0], 'WARNING: LIVE CHANGE. ' + title + '?');
    assert.deepEqual(params.requestedSchema.properties.approve, { type: 'boolean', title });
    assert.deepEqual(params.requestedSchema.required, ['approve']);
    assert(params.message.includes('real shop'));
    const payload = params.message.slice(params.message.indexOf('\n{') + 1);
    assert.deepEqual(JSON.parse(payload), privateReview);
    if (duringPrompt) await duringPrompt();
    return reply;
  });
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['--import', preload, 'dist/index.js'], env: { ...env, MECHANIC_OFFLINE: '1' }, stderr: 'pipe',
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
}

async function call(client: Client, args: Record<string, unknown> = { id }, name = target.action + '_' + target.kind) {
  const response = await client.callTool({ name, arguments: args });
  clean(JSON.stringify(response));
  return response;
}
try {
  await writeFile(file, credential, { mode: 0o600 });
  await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve));
  const address = api.address();
  assert(address && typeof address === 'object');
  // Only the test child intercepts the pinned staging hostname.
  await writeFile(preload, `
    const localFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      const parsed = new URL(url);
      if (parsed.origin !== 'https://api-staging.mechanic.dev' || options.redirect !== 'error') throw Error('Unexpected destination');
      return localFetch('http://127.0.0.1:${address.port}' + parsed.pathname, options);
    };
  `);

  assert.throws(() => authoringConfig({ ...live, MECHANIC_TASK_AUTHORING: '' }));
  assert.throws(() => authoringConfig({ ...live, MECHANIC_ACTIVATION: 'production' }));
  assert.throws(() => authoringConfig({ ...live, MECHANIC_API_URL: 'https://api.mechanic.dev' }));
  for (const env of [{}, authoring]) {
    await run({}, async client => {
      const { tools } = await client.listTools();
      assert(tools.some(tool => tool.name === 'search_docs'));
      assert.equal(tools.some(tool => tool.name === 'preview_task'), env === authoring);
      assert(!tools.some(tool => names.includes(tool.name)));
    }, env);
  }
  for (const capabilities of [{}, { elicitation: { url: {} } }]) {
    await run(capabilities, async client => assert((await call(client)).isError));
  }
  await run({ elicitation: { form: {} } }, async client => {
    const { tools } = await client.listTools();
    const exposed = tools.filter(tool => names.includes(tool.name));
    assert.equal(exposed.length, 6);
    for (const tool of exposed) {
      assert.equal(tool.annotations?.destructiveHint, true);
      assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}), ['id']);
    }
    for (const bad of [{ id: 'other/path' }, { id, approve: true }, { id, action: 'disable' }, { id, review_token: 'cross-channel-proof' }]) {
      assert((await call(client, bad)).isError);
    }
    assert.equal(verifies, 0);

    for (review of [
      { shop: 'elsewhere.myshopify.com' }, { kind: 'form' }, { id: otherId }, { action: 'disable' },
      { version: ' ' }, { name: '' }, { definition: {} }, { warnings: [] }, { warnings: [' '] },
      { review_token: null }, { review_token: privateReview.version }, { warnings: [credential] },
    ]) assert((await call(client)).isError);
    review = {};
    for (reviewStatus of [201, 400, 403, 404, 409, 429, 503]) {
      const error = await call(client);
      assert(error.isError);
      if (reviewStatus === 429) assert.match(JSON.stringify(error.content), /28 seconds/);
    }
    reviewStatus = 200;
    assert.equal(prompts, 0);
    for (reply of [{ action: 'decline' }, { action: 'cancel' }, { action: 'accept', content: { approve: false } }] as ElicitResult[]) {
      assert((await call(client)).isError);
    }
    assert.equal(prompts, 3);
    reply = { action: 'accept', content: { approve: true } };
    duringPrompt = async () => { expectedShop = 'other.myshopify.com'; };
    assert((await call(client)).isError);
    expectedShop = shop;
    assert.equal(confirms, 0);

    duringPrompt = async () => {
      const duplicate = await call(client, { id }, 'publish_form');
      assert(duplicate.isError);
      assert.match(JSON.stringify(duplicate.content), /already in progress/);
    };
    assert(!(await call(client)).isError);
    duringPrompt = undefined;
    assert.equal(prompts, 5);
    assert.equal(confirms, 1);
    for (const [action, kind, desired] of operations) {
      target = { action, kind, id };
      active = desired;
      const response = await call(client);
      assert.deepEqual(response.structuredContent, { ...target, status: 'confirmed', active });
    }
    assert.equal(confirms, 7);
    outcome = { status: 'pending', active: null };
    assert.deepEqual((await call(client)).structuredContent, { ...target, status: 'pending', active: null });
    for (outcome of [
      { kind: 'task' }, { action: 'activate' }, { id: otherId }, { shop: 'elsewhere.myshopify.com' },
      { status: 'pending', active: false }, { active: null }, { active: !active }, { status: 'failed' },
      { definition: privateReview.definition },
    ]) assert((await call(client)).isError);
    outcome = {};
    for (const [code, message] of [[409, /state/], [429, /28 seconds/], [503, /unknown/]] as const) {
      confirmStatus = code;
      const before: number = confirms;
      const error = await call(client);
      assert(error.isError);
      assert.match(JSON.stringify(error.content), message);
      assert.equal(confirms, before + 1);
    }
    assert.equal(verifies, reviews + confirms + 1, 'One failed verification and one per request');
  });
  console.log('Six opt-in live commands passed using synthetic reviews via stdio and loopback HTTP.');
} finally {
  api.close();
  await rm(folder, { recursive: true, force: true });
}
