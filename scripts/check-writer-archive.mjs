// Exercise the same reader as the live updater against the contract checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { bundledWriters, readWriters } from '../dist/core/writers.js';
const cwd = process.argv[2];
if (!cwd) throw Error('Supply the pinned mechanic-skills checkout');
const git = (...args) => execFileSync('git', args, { cwd, maxBuffer: 8 * 1024 * 1024 });
const revision = git('rev-parse', 'HEAD').toString().trim();
const bytes = git('archive', '--format=zip', '--prefix=mechanic-skills-' + revision + '/', revision);
const { writers } = await readWriters(bytes, revision);
assert.deepEqual(writers.task, bundledWriters.task);
for (const kind of ['form', 'function']) {
  assert.deepEqual(writers[kind](), bundledWriters[kind]());
  for (const family of bundledWriters[kind]().families) {
    assert.deepEqual(writers[kind](family), bundledWriters[kind](family));
  }
  console.log(kind, writers[kind]().families.length, 'available starters match', revision);
}
