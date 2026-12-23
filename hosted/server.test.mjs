import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { endpoint } from './server.mjs';

async function local(t, onEvent) {
  const http = endpoint(null, onEvent);
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => http.close());
  return new URL('http://127.0.0.1:' + http.address().port + '/mcp');
}

test('negotiate, discover and repeat the reviewed plan', async (t) => {
  const url = process.env.TEST_MCP_URL ? new URL(process.env.TEST_MCP_URL) : await local(t);
  assert.ok(url.protocol === 'https:' || url.hostname === '127.0.0.1');
  assert.ok(!url.username && !url.password && !url.search && !url.hash);
  const client = new Client({ name: 'pilot-check', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(url));
  assert.equal(client.getServerVersion().name, 'mechanic');
  assert.match(client.getInstructions(), /manually sorted collections/);
  const capabilities = client.getServerCapabilities();
  assert.equal(capabilities.resources, undefined);
  assert.equal(capabilities.prompts, undefined);
  const { tools } = await client.listTools();
  const name = 'preview_move_sold_out_products_to_bottom';
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [name],
  );
  assert.match(tools[0].description, /out-of-stock products last/);
  assert.deepEqual(tools[0].inputSchema.properties, {});
  assert.equal(tools[0].annotations.readOnlyHint, true);
  const result = await client.callTool({ name, arguments: {} });
  assert.doesNotMatch(result.content[0].text, /https?:/);
  assert.deepEqual(await client.callTool({ name, arguments: {} }), result);
  for (const phrase of [
    'Product variant out of stock',
    'Move sold-out products to the bottom of collections',
    'More in Admin',
    'Apps → Flow',
    'manually sorted',
    'Restocking',
    'Nothing has been created',
  ]) {
    assert.ok(result.content[0].text.includes(phrase));
  }
  await assert.rejects(client.callTool({ name, arguments: { shop: 'invalid' } }), /takes no arguments/);
  await assert.rejects(client.callTool({ name: 'execute', arguments: {} }), /Unknown preview tool/);
});

test('reject unexpected hosts, origins, methods, payloads and excessive requests', async (t) => {
  const url = await local(t);
  const post = async (body, headers = {}) =>
    (
      await fetch(url, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json', ...headers },
      })
    ).status;
  const send = (headers, chunks) =>
    new Promise((resolve, reject) => {
      const req = request(
        url,
        { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', reject);
      for (const chunk of chunks) req.write(chunk);
      req.end();
    });
  assert.equal(await send({ host: 'wrong.example' }, ['{}']), 403);
  assert.equal(await send({}, ['x'.repeat(8192), 'x'.repeat(8193)]), 413);
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await fetch(new URL('/other', url))).status, 404);
  assert.equal(await post('{}', { origin: 'https://untrusted.example' }), 403);
  assert.equal(await post('{}', { 'content-type': 'text/plain' }), 415);
  assert.equal(await post('['), 400);
  assert.equal(await post('[]'), 400);
  assert.equal(await post('x'.repeat(16385)), 413);
  assert.equal(await post('{"method":"ping"}'), 406);
  const ping = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
  const accept = 'application/json, text/event-stream';
  assert.equal(await post(ping, { accept, 'mcp-protocol-version': 'bad' }), 400);
  assert.equal(await post(ping, { accept, origin: 'https://shell.shopify.com' }), 200);
  for (let i = 0; i < 60; i++) if ((await post('{}')) === 429) return;
  assert.fail('rate limit missing');
});

test('refuse credentials, privileged operations and free text without logging or reflecting input', async (t) => {
  const events = [];
  const url = await local(t, (event) => events.push(event));
  const marker = 'synthetic-marker';
  const post = (method, params, headers = {}) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  for (const header of ['authorization', 'cookie', 'proxy-authorization']) {
    assert.equal((await post('tools/list', {}, { [header]: marker })).status, 403);
  }
  for (const [method, params, code] of [
    ['resources/read', { uri: marker }, -32601],
    ['tools/call', { name: 'get_task', arguments: { id: marker } }, -32602],
    [
      'tools/call',
      { name: 'preview_move_sold_out_products_to_bottom', arguments: { [marker]: marker } },
      -32602,
    ],
    [marker, {}, -32601],
  ]) {
    const response = await post(method, params);
    const result = await response.json();
    assert.equal(result.error.code, code);
    assert.equal(JSON.stringify(result).includes(marker), false);
  }
  assert.deepEqual(events, []);
});
