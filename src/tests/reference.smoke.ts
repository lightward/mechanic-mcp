import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'reference-test', version: '1' });
const call = (name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ name, arguments: args }) as Promise<{ structuredContent?: Record<string, unknown>; isError?: boolean }>;
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/index.js'], env: { MECHANIC_OFFLINE: '1' } }));
  const listing = await call('list_event_topics', { source: 'shopify', query: 'orders/create' });
  assert((listing.structuredContent?.topics as string[]).includes('shopify/orders/create'));
  const topic = await call('get_event_topic', { topic: 'shopify/orders/create' });
  assert.deepEqual(topic.structuredContent?.liquid_variables, ['event', 'order']);
  assert.equal((topic.structuredContent?.sample as Record<string, unknown>).email, 'customer@example.com');
  assert((await call('get_event_topic', { topic: 'user/custom/run' })).isError);
  assert((await call('get_event_topic', { topic: 'shopify/orders/create', shop: 'example' })).isError);
  const types = (await call('list_action_types')).structuredContent?.actions as string[];
  assert(types.includes('email'));
  assert.equal((await call('get_action_type', { type: 'email' })).structuredContent?.supports_preview, true);
  assert((await call('get_action_type', { type: '__proto__' })).isError);
  console.log('Offline topic and action reference passed.');
} finally {
  await client.close();
}
