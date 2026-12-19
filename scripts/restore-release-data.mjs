// Build exactly the public snapshot reviewed for this release, even after Learn changes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { tsImport } from 'tsx/esm/api';

const source = new URL('./release/', import.meta.url);
const output = new URL('../dist/data/', import.meta.url);
const input = readFileSync(new URL('records.json.gz', source));
const metadata = readFileSync(new URL('manifest.json', source));
const manifest = JSON.parse(metadata);
assert.equal(createHash('sha256').update(input).digest('hex'), manifest.recordsSha256, 'Release data changed');
for (const name of ['docs', 'tasks']) {
  assert.equal(manifest.sources[name].repository, 'lightward/mechanic-' + name);
  assert.match(manifest.sources[name].revision, /^[a-f0-9]{40}$/);
}
const records = JSON.parse(gunzipSync(input, { maxOutputLength: 16 * 1024 * 1024 }));
const docs = records.filter(record => record.kind === 'doc').length;
const tasks = records.filter(record => record.kind === 'task').length;
assert(docs && tasks && docs + tasks === records.length);
assert.deepEqual({ docs, tasks, total: records.length }, manifest.counts);
assert.equal(new Set(records.map(record => record.id)).size, records.length);
const { buildIndex } = await tsImport('../src/core/indexer.ts', import.meta.url);
const index = gzipSync(JSON.stringify(buildIndex(records)));
mkdirSync(output, { recursive: true });
writeFileSync(new URL('records.json.gz', output), input);
writeFileSync(new URL('manifest.json', output), metadata);
writeFileSync(new URL('index.json.gz', output), index);
