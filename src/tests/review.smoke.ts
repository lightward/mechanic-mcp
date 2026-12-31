import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerReview, reviewShop } from '../mcp/review.js';

assert.equal(reviewShop([]), undefined);
assert.throws(() => reviewShop(['--review-shop', 'shop.myshopify.com/other']));
const shop = reviewShop(['--review-shop', 'example.myshopify.com'])!;
for (const args of [[], ['--review-shop', shop]]) {
  const client = new Client({ name: 'review-stdio', version: '1' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['dist/index.js', ...args],
        env: { MECHANIC_OFFLINE: '1' },
      }),
    );
    const { prompts } = await client.listPrompts();
    assert.deepEqual(prompts.map(({ name }) => name).sort(), args.length
      ? ['get-started-mechanic', 'investigate-mechanic-event', 'test-mechanic-draft']
      : ['get-started-mechanic']);
    for (const { name } of prompts) {
      const { messages } = await client.getPrompt({ name });
      assert.equal(messages.length, 1);
      assert.equal(messages[0].role, 'user');
      const content = messages[0].content;
      assert.ok(content.type === 'text');
      if (name === 'get-started-mechanic') assert.match(content.text, /fictional order/);
      else assert.match(content.text, /wait for my confirmation/);
      assert.match(content.text, args.length ? /example\.myshopify\.com/ : /--review-shop/);
    }
    const { tools } = await client.listTools();
    const reviews = tools.filter((tool) => tool.name.endsWith('_mechanic_review'));
    assert.equal(reviews.length, args.length ? 2 : 0);
    if (args.length) {
      const reply = await client.callTool({
        name: 'collect_mechanic_review',
        arguments: {
          request_id: '15614bdd-a166-4ef7-9ae9-f244e75c7df0',
        },
      });
      assert.equal(reply.isError, true);
    }
  } finally {
    await client.close();
  }
}

const tools = new Map<string, (args: unknown) => Promise<{ content: { text: string }[]; isError: boolean }>>();
registerReview(
  {
    registerTool(name: string, options: any, run: any) {
      tools.set(name, async (args) => run(options.inputSchema.parse(args)));
    },
  } as unknown as McpServer,
  shop,
);
const request = tools.get('request_mechanic_review')!;
const collect = tools.get('collect_mechanic_review')!;
const ticket = 'e'.repeat(64);
let count = 0;
globalThis.fetch = async (url, init) => {
  const headers = new Headers(init?.headers);
  assert.equal(headers.get('X-Mechanic-Shop-Domain'), shop);
  assert.equal(init?.redirect, 'error');
  if (!count++) {
    assert.equal(url, 'https://api.mechanic.dev/v1/cli/start');
    assert.equal(headers.has('Authorization'), false);
    return Response.json({ code: '12345678AA', ticket });
  }
  assert.equal(headers.get('Authorization'), 'Bearer ' + ticket);
  return Response.json(count === 2 ? { pending: true } : { result: { events: [] } });
};
await assert.rejects(request({ request: { operation: 'connect' } }));
await assert.rejects(request({ request: { operation: 'list', shop: 'other.myshopify.com' } }));
const start = await request({ request: { operation: 'list' } });
assert(!JSON.stringify(start).includes(ticket));
const { request_id } = JSON.parse(start.content[0].text);
assert.match((await collect({ request_id })).content[0].text, /Waiting/);
assert.match((await collect({ request_id })).content[0].text, /events/);
assert((await collect({ request_id })).isError);
assert.equal(count, 3);
console.log('One-time review passed.');

const useSession = tools.get('use_mechanic_development')!;
const token = 'mdev_' + 'd'.repeat(64);
const expires_at = new Date(Date.now() + 1800000).toISOString();
let approvals = 0;
let tests = 0;
let traces = 0;
let retry = true;
let failure: number | undefined;
const eventId = '15614bdd-a166-4ef7-9ae9-f244e75c7df0';
const link = 'https://admin.shopify.com/store/' + shop.split('.')[0] + '/apps/mechanic/events/' + eventId;
globalThis.fetch = async (url, init) => {
  const headers = new Headers(init?.headers);
  if (String(url).endsWith('/start')) {
    approvals++;
    return Response.json({ code: '12345678AA', ticket });
  }
  if (String(url).endsWith('/collect') && retry) {
    retry = false;
    return new Response(null, { status: 503 });
  }
  if (String(url).endsWith('/collect'))
    return Response.json({ result: { token, expires_at, scope: { live_reads: true } } });
  assert.equal(headers.get('Authorization'), 'Bearer ' + token);
  assert.equal(init?.redirect, 'error');
  if (failure) return Response.json({ message: 'private', token }, { status: failure });
  if (init?.method === 'DELETE') return new Response(null, { status: 204 });
  const body = JSON.parse(String(init?.body));
  if (body.operation === 'simulate') {
    assert.deepEqual(body.input.scenario, { answers: {}, expect: [] });
    return Response.json({ result: { simulation: true, performed_actions: 0, status: 'mismatch' }, expires_at });
  }
  if (body.operation === 'trace') {
    traces++;
    assert.deepEqual(body.input, {});
    return Response.json({ result: { follow: true, events: [{ id: eventId }] }, expires_at });
  }
  if (body.operation === 'result') {
    assert.equal(body.input.action_run_id, eventId);
    return Response.json({ result: { omitted: 'pending' }, expires_at });
  }
  if (body.input.recorded_event_id) {
    assert.equal(body.input.recorded_event_id, eventId);
    assert(!('topic' in body.input || 'data' in body.input));
    assert.equal(body.input.compare_task_id, eventId);
    return Response.json({ result: { status: 'unchecked', logs: [8273], comparison: { changes: ['email.to'] } }, expires_at });
  }
  if (body.operation === 'sample') {
    assert.equal(body.input.event_id, eventId);
    return Response.json({
      result: { event_attributes: { topic: 'user/dev/run', source: 'customer_account', data: { id: 1 } }, expected_actions: {} },
    });
  }
  if (body.input.data.id === 1) {
    assert.equal(body.input.form_source, 'customer_account');
    assert.deepEqual(body.input.expected_actions, {});
    return Response.json({ result: { status: 'mismatch' } });
  }
  tests++;
  return Response.json({ result: { logs: ['fixture'] }, expires_at });
};
assert(
  (
    await request({
      request: { operation: 'development', trace: { event_id: link.replace('/store/', '/store/other-') } },
    })
  ).isError,
);
const [info, concurrent] = await Promise.all([
  request({ request: { operation: 'development', live_reads: true, follow: true, results: true, recorded_data: true, trace: { task_name: 'Send email' } } }),
  request({ request: { operation: 'development', live_reads: true } }),
]);
assert(concurrent.isError);
assert.match(concurrent.content[0].text, /previous development request/);
assert.equal(approvals, 1);
assert.match(
  (await collect({ request_id: JSON.parse(info.content[0].text).request_id })).content[0].text,
  /Retry collection/,
);
const approval = await collect({ request_id: JSON.parse(info.content[0].text).request_id });
assert(!JSON.stringify(approval).includes(token));
await assert.rejects(useSession({ request: { operation: 'publish' } }));
for (const [status, expected] of [
  [400, /inputs/],
  [403, /Outside approved access/],
  [404, /Event or Task/],
  [429, /Retry later/],
  [503, /Retry later/],
] as const) {
  failure = status;
  const response = await useSession({ request: { operation: 'logs', event_id: eventId } });
  assert(response.isError);
  assert.match(response.content[0].text, expected);
  assert(!JSON.stringify(response).includes(token));
}
failure = undefined;
const workflow = await useSession({
  request: { operation: 'simulate', form: {}, task: {}, scenario: { answers: {}, expect: [] } },
});
assert(workflow.isError);
assert.match(workflow.content[0].text, /mismatch/);
assert(!JSON.stringify(workflow).includes(token));
for (let i = 0; i < 2; i++) {
  const answer = await useSession({
    request: { operation: 'test', topic: 'user/dev/run', data: {}, script: '{% log true %}' },
  });
  assert.match(answer.content[0].text, /fixture/);
  assert(!JSON.stringify(answer).includes(token));
}
const checked = await useSession({
  request: { operation: 'test', script: '{% log true %}', from_event: link, task_id: eventId },
});
assert(checked.isError);
assert.match(checked.content[0].text, /replaced_values/);
assert.match(checked.content[0].text, /mismatch/);
assert.equal(approvals, 1);
assert.equal(tests, 2);
const frame = JSON.parse((await useSession({ request: { operation: 'trace' } })).content[0].text);
const same = await useSession({ request: { operation: 'trace', after: frame.revision } });
assert.deepEqual(JSON.parse(same.content[0].text), { shop, expires_at, revision: frame.revision, changed: false });
assert.equal(traces, 3);
const pending = await useSession({ request: { operation: 'result', action_run_id: eventId } });
assert(pending.isError);
assert.match(pending.content[0].text, /pending/);
const recorded = await useSession({ request: { operation: 'test', recorded: true, from_event: link, compare_task_id: eventId, script: '{% log order.id %}' } });
assert.match(recorded.content[0].text, /8273/);
assert.match(recorded.content[0].text, /customer details/);
assert.deepEqual(JSON.parse(recorded.content[0].text).result.comparison.changes, ['email.to']);
assert(!JSON.stringify(recorded).includes(token));
assert((await useSession({ request: { operation: 'test', recorded: true, script: '{% log true %}' } })).isError);
assert.equal(approvals, 1);
assert(!(await useSession({ request: { operation: 'stop' } })).isError);
assert((await useSession({ request: { operation: 'status' } })).isError);
const second = await request({ request: { operation: 'development', live_reads: true } });
await collect({ request_id: JSON.parse(second.content[0].text).request_id });
failure = 401;
const ended = await useSession({ request: { operation: 'trace' } });
assert.match(ended.content[0].text, /session has ended/);
assert.match((await useSession({ request: { operation: 'status' } })).content[0].text, /No current/);
console.log('Repeated development tests passed.');

let direct = false;
globalThis.fetch = async (url, init) => {
  assert.equal(new Headers(init?.headers).get('X-Mechanic-Client'), 'mcp');
  const body = JSON.parse(String(init?.body));
  assert.equal(body.review_link, true);
  assert.equal(body.input.trace.event_id, eventId);
  return Response.json({
    ticket, review_id: direct ? 'a'.repeat(32) : '../other', phrase: 'Amber Maple', url: 'https://evil.example',
  });
};
const investigate = () => request({ request: { operation: 'development', trace: { event_id: link } } });
assert((await investigate()).isError);
direct = true;
const linked = await investigate();
const target = JSON.parse(linked.content[0].text);
assert.equal(target.url, link.split('/events/')[0] + '/connect/' + 'a'.repeat(32));
assert.equal(target.phrase, 'Amber Maple');
assert.match(target.next, /end this turn/);
assert.match(target.next, /only after the person confirms approval/);
assert(!('code' in target));
assert(!JSON.stringify(linked).includes(ticket));
console.log('Direct event review passed.');
