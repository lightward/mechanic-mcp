import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import authoring from '../../vendor/authoring/engine.cjs';

const client = new Client({ name: 'portable-authoring-smoke', version: '1' });
const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
async function read(name: string, args: Record<string, unknown>) {
  const response = await call(name, args);
  assert(!response.isError, JSON.stringify(response.content));
  const data = response.structuredContent;
  assert(data && typeof data === 'object');
  assert(Array.isArray(response.content) && response.content.length === 1);
  assert.deepEqual(JSON.parse(response.content[0].text), data);
  assert(!('draft' in data));
  return data as Record<string, unknown>;
}

try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/index.js'], env: { MECHANIC_OFFLINE: '1', MECHANIC_DATA_PATH: 'dist/data' } }));
  const instructions = client.getInstructions() ?? '';
  const { tools } = await client.listTools();
  assert(!tools.some(tool => /^(preview|save)_/.test(tool.name)));
  let carts = 0;
  for (const [kind, getGuide] of [
    ['form', authoring.formWritingGuide],
    ['function', authoring.functionWritingGuide],
  ] as const) {
    const guide = 'get_' + kind + '_writing_guide';
    const validate = 'validate_' + kind + '_definition';
    for (const tool of [guide, validate]) {
      const metadata = tools.find(item => item.name === tool);
      assert.equal(metadata?.annotations?.readOnlyHint, true);
      assert.equal(metadata?.annotations?.openWorldHint, false);
      assert(instructions.includes(tool));
    }
    const expected = getGuide();
    if (kind === 'form') {
      expected.families = expected.families.filter(family =>
        !Object.hasOwn((getGuide(family).example as { definition: object }).definition, 'information'));
      assert(expected.families.includes('order-request'));
      assert(!expected.families.includes('order-update'));
      assert((await call(guide, { family: 'order-update' })).isError);
      const saved = JSON.stringify(getGuide('order-update').example);
      assert.equal((await read(validate, { json: saved })).valid, true);
    }
    assert.deepEqual(await read(guide, {}), expected);
    assert.match(expected.sha256, /^[a-f0-9]{64}$/);
    assert(expected.version && expected.guide && expected.schema && expected.families.length);
    for (const family of expected.families) {
      const actual = await read(guide, { family });
      assert.deepEqual(actual, { ...getGuide(family), families: expected.families });
      const json = JSON.stringify(actual.example);
      const report = await read(validate, { json });
      assert.equal(report.valid, true, family);
      if (kind === 'function') {
        assert(Array.isArray(report.carts) && report.carts.length);
        assert(report.carts.every(cart => cart.status === 'Passed'), family);
        carts += report.carts.length;
      }
    }
    for (const family of ['../package.json', '__proto__', 'constructor']) {
      assert((await call(guide, { family })).isError);
    }
    assert.equal((await read(validate, { json: '{' })).valid, false);
    assert((await call(validate, { json: '{}', publish: true })).isError);
    console.log(kind + ' guide and validation passed for ' + expected.families.length + ' examples.');
  }

  const validateForm = 'validate_form_definition';
  const json = JSON.stringify(authoring.formWritingGuide('basic-form').example);
  const answers = { name: 'Sample', email: 'preview@example.com', message: 'Private synthetic message' };
  const cases = [
    { name: 'Complete', answers, expected: { errors: [], fields: answers } },
    { name: 'Required', answers: {}, expected: { errors: ['name', 'email', 'message'] } },
    { name: 'Observe', answers },
  ];
  const report = await read(validateForm, { json, cases });
  assert.equal(report.valid, true);
  assert(Array.isArray(report.cases));
  assert.deepEqual(report.cases.map(item => item.status), ['Passed', 'Passed', 'Inputs only']);
  assert.deepEqual(report.cases[0].submittedKeys.sort(), Object.keys(answers).sort());
  assert(!JSON.stringify(report).includes(answers.message));
  const wrong = { name: 'Wrong payload', answers, expected: { fields: { ...answers, message: 'wrong' } } };
  const mismatch = await read(validateForm, { json, cases: [wrong] });
  assert.equal(mismatch.valid, false);
  assert(!JSON.stringify(mismatch).includes(answers.message));
  assert((await call(validateForm, { json, cases: Array(21).fill(cases[0]) })).isError);

  // Exercise the shared visibility and submission code, including a file
  // field and an answer that must not survive when its field is hidden.
  const details = { product: 'Chair', issue: 'Assembly', name: 'Example', email: answers.email };
  const warranty = await read(validateForm, {
    json: JSON.stringify(authoring.formWritingGuide('warranty-request').example),
    cases: [
      { name: 'Has order', answers: { ...details, has_order_number: 'yes' }, expected: { errors: ['order_number'] } },
      { name: 'No order', answers: { ...details, has_order_number: 'no', order_number: 'private-order' }, expected: { errors: [] } },
    ],
  });
  assert.equal(warranty.valid, true);
  assert(Array.isArray(warranty.cases));
  assert(warranty.cases[0].visible.includes('order_number'));
  assert(!warranty.cases[0].visible.includes('receipt'));
  assert(warranty.cases[1].visible.includes('receipt'));
  assert(!warranty.cases[1].visible.includes('order_number'));
  assert(!warranty.cases[1].submittedKeys.includes('order_number'));
  assert(!JSON.stringify(warranty).includes('private-order'));

  const rule = JSON.parse(JSON.stringify(authoring.functionWritingGuide('discount').example));
  rule.definition.testCarts[0].expected.cents += 1;
  const changed = await read('validate_function_definition', { json: JSON.stringify(rule) });
  assert.equal(changed.valid, false);
  assert(Array.isArray(changed.carts) && changed.carts[0].status === 'Changed');
  console.log('Offline previews passed for ' + carts + ' carts, Form answers and deliberate mismatches.');
} finally {
  await client.close();
}
