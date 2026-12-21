import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const artifact = new URL('../../vendor/mechanic-task-writer.json', import.meta.url);
const { name, version, sha256, core, guide, references } = JSON.parse(readFileSync(artifact, 'utf8'));
const filenames = Object.keys(references).sort();
const payload = { name, version, core, guide, references: Object.fromEntries(filenames.map(key => [key, references[key]])) };
assert.equal(createHash('sha256').update(JSON.stringify(payload)).digest('hex'), sha256);
assert(guide.includes(core));
assert(filenames.includes('shop-events.md'));
const watchSection = 'shopify-watch-fields.md';
assert(filenames.includes(watchSection));
assert(core.includes(watchSection));
assert(!core.includes(references[watchSection]), 'Load watch paths on demand');

const client = new Client({ name: 'skill-smoke', version: '1' });
const tool = 'get_task_writing_guide';
const call = (args: Record<string, unknown>) => client.callTool({ name: tool, arguments: args });
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/index.js'], env: { MECHANIC_OFFLINE: '1', MECHANIC_DATA_PATH: 'dist/data' } }));
  const instructions = client.getInstructions() ?? '';
  assert.match(instructions, /get_task_writing_guide.*"section":"core"/);
  for (const part of [sha256, core, guide, references[watchSection]]) {
    assert(!instructions.includes(part), 'Load the current Task skill and its metadata on demand');
  }
  const { tools } = await client.listTools();
  assert(!tools.some(t => t.name.includes('task_draft')));
  const registered = tools.find(t => t.name === tool);
  assert(registered?.annotations?.readOnlyHint);
  assert.equal(registered.annotations.openWorldHint, false);

  for (const section of [undefined, 'guide', 'core', ...filenames]) {
    const result = await call(section ? { section } : {});
    const expected = !section || section === 'guide' ? guide : section === 'core' ? core : references[section];
    assert(!result.isError);
    assert.deepEqual(result.structuredContent, {
      name, version, sha256, section: section ?? 'guide', instructions: expected, references: filenames,
    });
    assert(Array.isArray(result.content) && result.content[0]?.text.endsWith(expected));
  }
  for (const section of ['../package.json', '../../.env', 'constructor', '__proto__', 'unknown.md', null]) {
    assert((await call({ section })).isError, `Should reject ${section}`);
  }
  console.log(`Task guide smoke passed for ${name} ${version}, ${filenames.length} references, ${sha256}.`);
} finally {
  await client.close();
}
