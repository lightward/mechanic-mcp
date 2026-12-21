import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { bundledWriters, openWriters, readWriters } from '../dist/core/writers.js';
import { save } from '../dist/core/catalog.js';
import { hash } from '../dist/core/public-sources.js';
import engine from '../vendor/authoring/engine.cjs';

const main = 'https://api.github.com/repos/lightward/mechanic-skills/commits/main';
const archive = 'https://codeload.github.com/lightward/mechanic-skills/zip/';
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'writing-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Real Git archives with synthetic releases. No sibling checkout or network required.
const reference = 'mechanic-patterns-email.md';
const [major, minor, patch] = bundledWriters.task.version.split('.');
const next = n => [major, minor, Number(patch) + n].join('.');
const patches = { alpha: next(1), beta: next(2), gamma: next(3) };
function release(t, id, broken = '', taskVersion = patches[id]) {
  const cwd = temp(t);
  const git = (...args) => execFileSync('git', args, { cwd, env: {
    PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_DEFAULT_HASH: 'sha1',
  } });
  git('init', '-q', '-b', 'main');
  const digest = createHash('sha256');
  const add = (path, data) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    const content = typeof data === 'string' ? data : JSON.stringify(data);
    writeFileSync(join(cwd, path), content);
    digest.update(path + '\0').update(createHash('sha256').update(content).digest());
  };
  for (const kind of ['task', 'form', 'function']) {
    const name = 'mechanic-' + kind + '-writer';
    const version = kind === 'task' ? taskVersion : '1.0.1';
    const header = '---\nname: ' + name + '\nmetadata:\n  version: "' + version + '"\ndescription: Test\n---\n';
    const prefix = name + '/references/';
    if (kind === 'task') {
      add(name + '/SKILL.md', header + '## Writing and testing a Task\n' + id + '\n## More\nreferences/' + reference);
      for (const [file, text] of Object.entries(bundledWriters.task.references)) {
        if (file === 'shop-events.md' && broken === 'events') continue;
        const content = broken === 'size' ? 'é'.repeat(32769) : 'Task reference ' + id;
        add(prefix + file, file === reference ? content : text);
      }
    } else {
      add(name + '/SKILL.md', header + kind + ' ' + id);
      const writer = bundledWriters[kind];
      if (kind === 'form') {
        add(prefix + id + '.json', broken === 'example' ? { format: 'mechanic/form', definition: {} } : writer().example);
        add(prefix + 'order-update.json', engine.formWritingGuide('order-update').example);
      } else {
        add(prefix + 'example.json', writer(id === 'alpha' ? 'payment' : 'discount').example);
      }
      add(prefix + 'schema.json', broken === 'schema' ? {} : writer().schema);
    }
  }
  add('mechanic-cli/SKILL.md', 'Test');
  add('scripts/sync-task-writer.mjs', 'throw Error("must never run")');
  const skills = broken === 'lock' ? '0'.repeat(64) : digest.digest('hex');
  writeFileSync(join(cwd, 'authoring-lock.json'), JSON.stringify({ sources: { skills } }));
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', id);
  const revision = git('rev-parse', 'HEAD').toString().trim();
  const zip = git('archive', '--format=zip', '--prefix=mechanic-skills-' + revision + '/', revision);
  return { revision, zip };
}

test('cached guides must be compatible with the installed Task release', async t => {
  for (const version of ['1.0.0', '1.1.0', bundledWriters.task.version, '1.2.0', '1.1.2-beta']) {
    const dir = temp(t);
    const { zip: bytes } = release(t, 'alpha', version === '1.0.0' ? 'events' : '', version);
    assert(await save(dir, 'writers', { bytes, digest: hash(bytes) }));
    for (const offline of [true, false]) {
      const source = await openWriters(dir, offline);
      assert.equal(source.get(), bundledWriters);
      assert(source.get().task.references['shop-events.md']);
    }
  }
});

test('reject unreviewed, incompatible, corrupt and mixed releases without changing the offline copy', async t => {
  const dir = temp(t);
  const good = release(t, 'alpha');
  let candidate = good;
  let changed = false;
  let checks = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(Object.keys(options.headers).sort(), ['accept', 'user-agent']);
    if (url === main) return new Response(changed && checks++ ? good.revision : candidate.revision);
    assert.equal(url, archive + candidate.revision);
    return new Response(candidate.zip);
  });
  const source = await openWriters(dir, false);
  assert.match(await source.refresh(), /updated/);
  const current = source.get();
  assert.deepEqual(current.form().families, ['alpha']);
  for (const reason of ['example', 'schema', 'lock', 'events', 'size']) {
    candidate = release(t, 'beta', reason);
    await assert.rejects(readWriters(candidate.zip), /Incompatible starter|Update MCP|Unreviewed|Incompatible Task references/);
    assert.match(await source.refresh(), /incompatible/);
    assert.equal(source.get(), current);
  }
  for (const version of ['1.0.0', '1.1.0', bundledWriters.task.version, patches.alpha, '1.2.0', '1.1.03']) {
    candidate = release(t, 'beta', '', version);
    assert.match(await source.refresh(), /incompatible/);
    assert.equal(source.get(), current);
  }
  candidate = release(t, 'beta');
  await assert.rejects(readWriters(candidate.zip, good.revision));
  await assert.rejects(readWriters(candidate.zip.subarray(0, 300)));
  changed = true;
  assert.match(await source.refresh(), /incompatible/);
  assert.equal(source.get(), current);
  const offline = await openWriters(dir, true);
  assert.match(await offline.refresh(), /offline/);
  assert.deepEqual(offline.get().task, current.task);
  writeFileSync(join(dir, 'writers'), 'damaged');
  assert.equal((await openWriters(dir, true)).get(), bundledWriters);
});

test('a running MCP server updates all three tools on the timer and on demand', async t => {
  const dir = temp(t);
  const state = join(dir, 'state');
  const preload = join(dir, 'mock.mjs');
  const publish = id => {
    const { revision, zip } = release(t, id);
    writeFileSync(state, JSON.stringify({ revision, data: zip.toString('base64') }));
  };
  publish('alpha');
  writeFileSync(preload, `
    import { readFileSync } from 'node:fs';
    const timer = globalThis.setInterval;
    globalThis.setInterval = (fn, delay, ...args) => timer(fn, delay === 300000 ? 125 : delay, ...args);
    globalThis.fetch = async url => {
      const {revision, data} = JSON.parse(readFileSync(${JSON.stringify(state)}));
      if (url === '${main}') return new Response(revision);
      if (url === '${archive}' + revision) return new Response(Buffer.from(data, 'base64'));
      throw Error('Other public sources offline');
    };
  `);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['--import', preload, 'dist/index.js'], stderr: 'pipe',
    env: { HOME: dir, XDG_CACHE_HOME: dir },
  }));
  t.after(() => client.close());
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const startup = client.getInstructions();
  assert.match(startup, /get_task_writing_guide.*"section":"core"/);
  assert(!startup.includes(bundledWriters.task.core));
  async function verify(id, family) {
    for (let i = 0; i < 80; i++) {
      const { tools } = await client.listTools();
      const fields = kind => tools.find(x => x.name === 'get_' + kind + '_writing_guide').inputSchema.properties;
      if (fields('form').family.enum.includes(id)) {
        assert.deepEqual(fields('form').family.enum, [id]);
        assert.deepEqual(fields('function').family.enum, [family]);
        assert.deepEqual(fields('task').section.enum, ['core', 'guide', ...Object.keys(bundledWriters.task.references)]);
        const { structuredContent: core } = await call('get_task_writing_guide', { section: 'core' });
        assert.equal(core.instructions, '## Writing and testing a Task\n' + id);
        assert.equal(client.getInstructions(), startup);
        const events = await call('get_task_writing_guide', { section: 'shop-events.md' });
        assert.equal(events.structuredContent.instructions, bundledWriters.task.references['shop-events.md']);
        const result = await call('get_task_writing_guide', { section: reference });
        assert.equal(result.structuredContent.sha256, core.sha256);
        assert.equal(result.structuredContent.instructions, 'Task reference ' + id);
        for (const kind of ['form', 'function']) {
          const guide = await call('get_' + kind + '_writing_guide', { family: kind === 'form' ? id : family });
          assert.equal(guide.structuredContent.guide, kind + ' ' + id);
          const report = await call('validate_' + kind + '_definition', { json: JSON.stringify(guide.structuredContent.example) });
          assert.equal(report.structuredContent.valid, true);
        }
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('Missing updated tools for ' + id);
  }
  await verify('alpha', 'payment');
  publish('beta');
  await verify('beta', 'discount');
  for (const family of ['alpha', 'order-update'])
    assert((await call('get_form_writing_guide', { family })).isError);

  publish('gamma');
  assert.match((await call('refresh_index')).content[0].text, /Writing guides: (current|updated)/);
  await verify('gamma', 'discount');

  // A fresh offline session should use the verified cache rather than the packaged baseline.
  const offline = new Client({ name: 'offline', version: '1' });
  await offline.connect(new StdioClientTransport({
    command: process.execPath, args: ['dist/index.js'], stderr: 'pipe',
    env: { HOME: dir, XDG_CACHE_HOME: dir, MECHANIC_OFFLINE: '1' },
  }));
  t.after(() => offline.close());
  assert.equal(offline.getInstructions(), startup);
  const cached = await offline.callTool({ name: 'get_task_writing_guide', arguments: { section: 'core' } });
  assert.equal(cached.structuredContent.instructions, '## Writing and testing a Task\ngamma');
});
