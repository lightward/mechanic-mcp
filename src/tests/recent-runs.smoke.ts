import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerRecentRunTools } from '../mcp/recent-runs.js';

const shop = 'example.myshopify.com';
const invalidStartup = spawnSync(process.execPath, [fileURLToPath(new URL('../index.js', import.meta.url))], {
  env: { MECHANIC_SHOP_DOMAIN: shop, MECHANIC_DATA_PATH: process.env.MECHANIC_DATA_PATH },
  encoding: 'utf8',
  timeout: 10000,
  killSignal: 'SIGKILL',
});
assert.ifError(invalidStartup.error);
assert.equal(invalidStartup.status, 1);
assert.match(invalidStartup.stderr, /Shop debugging requires MECHANIC_DEBUG_TOKEN and a MECHANIC_SHOP_DOMAIN/);

const token = 'local-test-token';
const server = new McpServer({ name: 'run-tools', version: 'test' });
registerRecentRunTools(server, { MECHANIC_SHOP_DOMAIN: shop, MECHANIC_DEBUG_TOKEN: token });
const client = new Client({ name: 'test-client', version: 'test' });
const [local, remote] = InMemoryTransport.createLinkedPair();
const originalFetch = globalThis.fetch;
try {
  await server.connect(remote);
  await client.connect(local);
  assert.equal((await client.listTools()).tools.length, 3);
  globalThis.fetch = async (input, options) => {
    const url = new URL(input.toString());
    assert.equal(url.origin, 'https://api.mechanic.dev');
    assert.equal(url.searchParams.get('task_name'), 'Membership & renewal');
    assert.equal(new Headers(options?.headers).get('Authorization'), `Bearer ${token}`);
    assert.equal(new Headers(options?.headers).get('X-Mechanic-Shop-Domain'), shop);
    assert.equal(options?.redirect, 'error');
    return Response.json({runs: []});
  };
  const result = await client.callTool({name: 'list_recent_task_runs', arguments: {task: 'Membership & renewal'}});
  assert.deepEqual(result.content, [{type: 'text', text: '{"runs":[]}'}]);
  globalThis.fetch = async () => Response.json({ message: 'Several tasks have that name. Use the task ID from its Mechanic URL.' }, { status: 409 });
  const ambiguous = await client.callTool({ name: 'list_recent_task_runs', arguments: { task: 'Membership' } });
  assert.equal(ambiguous.isError, true);
  assert.deepEqual(ambiguous.content, [{type: 'text', text: 'Mechanic API 409: Several tasks have that name. Use the task ID from its Mechanic URL.'}]);
} finally {
  globalThis.fetch = originalFetch;
  await client.close();
  await server.close();
}
