import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import authoring from '../../vendor/authoring/engine.cjs';

const shop = 'example.myshopify.com';
const id = 'ac4815de-623d-4f7f-bf94-88a4ab3b33db';
const credential = 'synthetic-token-for-tests';
const token = 'synthetic-receipt-for-tests';
const answers = { name: 'Sample', email: 'test@example.com', message: 'Synthetic answer for local checks' };
const cases = [
  { name: 'Complete', answers, expected: { errors: [], fields: answers } },
  { name: 'Required', answers: {}, expected: { errors: ['name', 'email', 'message'] } },
];
const form = { json: JSON.stringify(authoring.formWritingGuide('basic-form').example), cases };
const rule = { json: JSON.stringify(authoring.functionWritingGuide('discount').example) };
const definitions = {
  form: authoring.validateFormDraft(form.json, cases).definition!,
  function: authoring.validateFunctionDraft(rule.json).definition!,
};
assert.equal(definitions.form.webhookId, null);
assert(Array.isArray(definitions.function.testCarts));
const saved = { shop, id, status: 'saved', active: false };
let prompts = 0;
let requests = 0;
let saves = 0;
let verified = false;
let verifiedShop = shop;
let status = 200;
let alter: Record<string, unknown> = {};
let reply: ElicitResult = { action: 'accept', content: { approve: true } };

// Intercept at fetch, never changing the production API origin or config.
// Real stdio and loopback HTTP verify both sides of the request boundary.
const api = http.createServer(async (req, res) => {
  requests++;
  assert.equal(req.headers.authorization, 'Bearer ' + credential);
  assert.equal(req.headers['x-mechanic-shop-domain'], shop);
  const send = (data: unknown) => res.end(JSON.stringify(data));
  if (req.url === '/v1/auth/verify') {
    assert.equal(req.method, 'GET');
    verified = verifiedShop === shop;
    return send({ shop: { shopify_domain: verifiedShop } });
  }
  assert(verified);
  verified = false;
  assert.equal(req.method, 'POST');
  assert.match(req.url!, /^\/v1\/(form|function)_authoring\/(preview|save)$/);
  const kind = req.url!.includes('/form_') ? 'form' : 'function';
  const definition = kind === 'form' ? { ...definitions.form, id } : definitions.function;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks).toString());
  if (req.url!.endsWith('/preview')) {
    assert.deepEqual(input, { definition: definitions[kind] });
    return send({ shop, definition, review_token: token, ...alter });
  }
  saves++;
  assert.deepEqual(input, { definition, review_token: token });
  if (status !== 200) {
    res.writeHead(status, { 'Retry-After': '17' });
    return send({ message: credential + token });
  }
  return send({ ...saved, ...alter });
});

const folder = await mkdtemp(join(tmpdir(), 'mechanic-portable-'));
const file = join(folder, 'synthetic');
const preload = join(folder, 'loopback.mjs');
const client = new Client({ name: 'staging-test', version: '1' }, { capabilities: { elicitation: { form: {} } } });
function clean(text: string) {
  assert(!text.includes(token) && !text.includes(credential) && !text.includes('review_token'));
}
client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
  prompts++;
  clean(params.message);
  const [heading] = params.message.split('\n', 1);
  const target = /^Create a new inactive (Form|Function) draft in the staging shop ([^?\s]+)\?$/.exec(heading);
  assert(target, 'Expected the confirmation heading to name the inactive draft and staging shop');
  assert.equal(target[2], shop);
  assert(params.message.includes('definition') && params.message.includes('Passed'));
  if (target[1] === 'Form') {
    assert(params.message.includes(id) && params.message.includes(answers.message));
  } else {
    assert(params.message.includes('testCarts'));
  }
  return reply;
});
const call = async (name: string, args: Record<string, unknown>) => {
  const response = await client.callTool({ name, arguments: args });
  const text = JSON.stringify(response);
  clean(text);
  assert(!text.includes(answers.message));
  return response;
};
let log = '';
try {
  await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve));
  const address = api.address();
  assert(address && typeof address === 'object');
  await writeFile(file, credential, { mode: 0o600 });
  await writeFile(preload, `
    const localFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      const parsed = new URL(url);
      if (parsed.origin !== 'https://api-staging.mechanic.dev' || options.redirect !== 'error') throw Error('Unexpected destination');
      return localFetch('http://127.0.0.1:${address.port}' + parsed.pathname, options);
    };
  `);
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['--import', preload, 'dist/index.js'], stderr: 'pipe',
    env: { MECHANIC_OFFLINE: '1', MECHANIC_TASK_AUTHORING: 'staging', MECHANIC_SHOP_DOMAIN: shop, MECHANIC_API_TOKEN_FILE: file },
  });
  transport.stderr?.on('data', chunk => log += chunk);
  await client.connect(transport);
  const { tools } = await client.listTools();
  for (const kind of ['form', 'function']) {
    for (const name of ['preview_' + kind, 'save_' + kind + '_draft']) {
      const tool = tools.find(item => item.name === name);
      assert(tool);
      assert.equal(tool.annotations?.readOnlyHint, name.startsWith('preview'));
      assert.deepEqual(tool.inputSchema.required, kind === 'form' ? ['json', 'cases'] : ['json']);
      clean(JSON.stringify(tool));
    }
  }
  for (const badCases of [[], [{ name: 'Unchecked', answers }], [{ name: 'Changed', answers, expected: { errors: ['name'] } }]]) {
    assert((await call('preview_form', { json: form.json, cases: badCases })).isError);
  }
  assert((await call('preview_form', { ...form, id })).isError);
  const hinted = { ...JSON.parse(form.json), webhook: { name: 'Existing webhook', topic: 'user/test/run' } };
  assert((await call('preview_form', { ...form, json: JSON.stringify(hinted) })).isError);
  const catalog = {
    json: JSON.stringify(authoring.formWritingGuide('availability-inquiry').example),
    cases: [{ name: 'Missing', answers: {}, expected: { errors: ['email', 'question', 'variant_id'] } }],
  };
  assert.equal(authoring.validateFormDraft(catalog.json, catalog.cases).report.valid, true);
  assert((await call('preview_form', catalog)).isError, 'Shop product selection is still required');
  const original = JSON.parse(rule.json);
  const changed = structuredClone(original.definition.testCarts);
  changed[0].expected.cents++;
  for (const change of [{ id }, { testCarts: [] }, { testCarts: changed }]) {
    const json = JSON.stringify({ ...original, definition: { ...original.definition, ...change } });
    assert((await call('preview_function', { json })).isError);
  }
  assert.equal(requests, 0, 'Invalid checks must fail before authentication');

  for (alter of [
    { definition: definitions.form }, { definition: { ...definitions.form, id, webhookId: id } },
    { shop: 'other.myshopify.com' }, { review_token: null },
  ]) assert((await call('preview_form', form)).isError);
  for (alter of [{ definition: { ...definitions.function, id } }, { definition: { ...definitions.function, testCarts: changed } }]) {
    assert((await call('preview_function', rule)).isError);
  }
  alter = {};
  for (const [kind, input] of [['form', form], ['function', rule]] as const) {
    const check = async () => {
      const response = await call('preview_' + kind, input);
      assert(!response.isError, JSON.stringify(response.content));
      assert.deepEqual((response.structuredContent as Record<string, unknown>).definition, kind === 'form' ? { ...definitions.form, id } : definitions.function);
    };
    const save = (change = {}) => call('save_' + kind + '_draft', { ...input, ...change });
    await check();
    const count = prompts;
    assert((await save(kind === 'form' ? { cases: cases.slice(1) } : { json: rule.json + ' ' })).isError);
    assert((await save()).isError);
    await check();
    assert((await save({ approve: true })).isError);
    assert((await save()).isError);
    await check();
    await call('preview_task', {});
    assert((await save()).isError);
    assert.equal(prompts, count);
    reply = { action: 'decline' };
    await check();
    assert((await save()).isError);
    assert.equal(prompts, count + 1);
    reply = { action: 'accept', content: { approve: true } };
    await check();
    const attempts: number = saves;
    verifiedShop = 'elsewhere.myshopify.com';
    assert((await save()).isError);
    verifiedShop = shop;
    assert.equal(saves, attempts);
    for (const [code, reason] of [[409, 'Refresh'], [422, '100'], [429, '17 seconds']] as const) {
      status = code;
      await check();
      const before: number = saves;
      const error = await save();
      assert(error.isError && JSON.stringify(error.content).includes(reason));
      assert((await save()).isError);
      assert.equal(saves, before + 1);
    }
    status = 200;
    await check();
    alter = { active: true };
    assert((await save()).isError);
    alter = {};
    await check();
    assert.deepEqual((await save()).structuredContent, saved);
    assert((await save()).isError);
  }
  console.log('Inactive Form and Function staging tools passed via stdio and loopback HTTP.');
} finally {
  await client.close();
  api.close();
  await rm(folder, { recursive: true, force: true });
  clean(log);
}
