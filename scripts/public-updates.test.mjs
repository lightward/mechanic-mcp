import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openCatalog } from '../dist/core/catalog.js';
import { buildIndex } from '../dist/core/indexer.js';
import { hash, maxBytes, parseSnapshot, readLibrary, update } from '../dist/core/public-sources.js';

const first = 'a'.repeat(40);
const second = 'b'.repeat(40);
const resources = 'https://learn.mechanic.dev/';
const marker = resources + 'docs-version.json';
const archive = 'https://codeload.github.com/lightward/mechanic-tasks/zip/';
const main = 'https://api.github.com/repos/lightward/mechanic-tasks/commits/main';
const fallback = { records: [], index: buildIndex([]), lastIndexed: new Date() };
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'public-mcp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function guides(revision, name) {
  return Buffer.from(JSON.stringify({ version: 1, revision, guides: [
    { slug: '/', content: '# Home' }, { slug: '/' + name, content: '# Guide ' + name },
  ] }));
}
function library(t, name, script = '{% log "sample" %}') {
  const cwd = temp(t);
  const git = (...args) => execFileSync('git', args, { cwd, env: {
    PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_DEFAULT_HASH: 'sha1',
  } });
  git('init', '-q', '-b', 'main');
  mkdirSync(join(cwd, 'tasks'));
  writeFileSync(join(cwd, 'ignore.json'), 'malformed');
  writeFileSync(join(cwd, 'tasks', name + '.json'), JSON.stringify({
    name, script, tags: ['sample'], subscriptions: ['user/test'], subscriptions_template: 'user/test',
    docs: 'Fixture', options: {}, online_store_javascript: 'Example only', unrelated: 'never retained',
  }));
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture');
  const revision = git('rev-parse', 'HEAD').toString().trim();
  const zip = git('archive', '--format=zip', '--prefix=mechanic-tasks-' + revision + '/', 'HEAD');
  return { revision, zip };
}
function fake(t, handle) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(url);
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.deepEqual(Object.keys(init.headers).sort(), ['accept', 'user-agent']);
    return handle(url);
  });
  return calls;
}
function docsReply(url, bytes, revision = first) {
  if (url === marker) return Response.json({ revision }, { headers: { 'x-mcp-docs-sha256': hash(bytes) } });
  assert.equal(url, resources + 'mcp-docs-v1.json');
  return new Response(bytes, { headers: { 'x-docs-revision': revision } });
}

test('one check per source, skip unchanged, replace edits at same pin, restart offline and roll back', async t => {
  const dir = temp(t);
  let bytes = guides(first, 'before');
  const a = library(t, 'initial');
  const b = library(t, 'replaced', '');
  let source = a;
  let broken = false;
  const calls = fake(t, url => {
    if (url.startsWith(resources)) return broken ? new Response('', { status: 503 }) : docsReply(url, bytes);
    if (url === main) return new Response(source.revision);
    assert.equal(url, archive + source.revision);
    return new Response(source.zip);
  });
  const c = await openCatalog(fallback, dir, false);
  const p = c.refresh();
  assert.equal(c.refresh(), p);
  assert.match(await p, /Guides: updated.*\nTask library: updated/);
  assert.equal(calls.length, 6);
  const original = c.getStore();
  assert.equal(original.records.length, 3);
  assert.match(await c.refresh(), /Guides: current.*\nTask library: current/);
  assert.equal(calls.length, 8);
  assert.equal(c.getStore(), original);
  source = b;
  broken = true;
  assert.match(await c.refresh(), /using local copy.*\nTask library: updated/);
  assert.deepEqual(c.getStore().records.map(x => x.id), ['doc:README.md', 'doc:before.md', 'task:replaced']);
  broken = false;
  bytes = guides(first, 'after');
  await c.refresh();
  assert.equal(c.getStore().index.documents[1].id, 'doc:after.md');
  assert.equal(original.records[1].id, 'doc:before.md');
  const offline = await openCatalog(fallback, dir, true);
  const n = calls.length;
  assert.match(await offline.refresh(), /offline/);
  assert.equal(calls.length, n);
  assert.deepEqual(offline.getStore().records, c.getStore().records);
  assert(!readFileSync(join(dir, 'tasks'), 'utf8').includes('never retained'));
  source = a;
  bytes = guides(first, 'before');
  await c.refresh();
  assert.deepEqual(c.getStore().records, original.records);
  writeFileSync(join(dir, 'docs'), 'corrupt');
  const restored = await openCatalog(fallback, dir, true);
  assert.deepEqual(restored.getStore().records.map(x => x.id), ['task:initial']);
});

test('reject mixed, missing, changed or oversized guide responses', async t => {
  const a = guides(first, 'before');
  let bad;
  fake(t, url => url === marker ? docsReply(url, a) : bad());
  for (const reply of [
    () => docsReply(resources + 'mcp-docs-v1.json', a, second),
    () => new Response(a),
    () => new Response('', { status: 301 }),
    () => new Response(a, {headers: { 'content-length': String(maxBytes + 1), 'x-docs-revision': first }}),
    () => docsReply(resources + 'mcp-docs-v1.json', guides(first, 'other')),
  ]) {
    bad = reply;
    await assert.rejects(update('docs'));
  }
  for (const name of ['../outside', '/absolute', 'bad?query']) {
    const b = guides(first, name);
    assert.throws(() => parseSnapshot('docs', b, hash(b)));
  }
});

test('do not cache a changed revision or partially readable archive', async t => {
  const source = library(t, 'fixture');
  const bytes = guides(first, 'before');
  let markers = 0, refs = 0;
  fake(t, url => {
    if (url === marker) return docsReply(url, bytes, markers++ ? second : first);
    if (url === main) return new Response(refs++ ? second : source.revision);
    if (url === archive + source.revision) return new Response(source.zip);
    return docsReply(url, bytes);
  });
  await assert.rejects(update('docs'), /changed/);
  await assert.rejects(update('tasks'), /changed/);
  await assert.rejects(readLibrary(source.zip, second));
  await assert.rejects(readLibrary(source.zip.subarray(0, 40), source.revision));
  const invalid = library(t, 'invalid', null);
  await assert.rejects(readLibrary(invalid.zip, invalid.revision));
});

test('rate limits keep each source independent and read-only caches still work', async t => {
  const dir = temp(t);
  const file = join(dir, 'file');
  writeFileSync(file, 'read-only fallback');
  const calls = fake(t, url => url === main ? new Response(null, { status: 429, headers: { 'retry-after': '60' } })
    : docsReply(url, guides(first, 'available')));
  const c = await openCatalog(fallback, file, false);
  assert.match(await c.refresh(), /memory only.*\nTask library: rate limited/);
  assert.match(await c.refresh(), /current.*\nTask library: rate limited/);
  assert.equal(c.getStore().records.length, 2);
  assert.equal(calls.filter(url => url === main).length, 1);
});

test('a running server follows additions, removals, manual and scheduled refresh with no search details sent', async t => {
  const dir = temp(t);
  const state = join(dir, 'state');
  const preload = join(dir, 'fixture.mjs');
  const requests = join(dir, 'calls');
  const write = (rev, name) => {
    const { revision, zip } = library(t, name);
    const data = guides(rev, name);
    writeFileSync(state, JSON.stringify({ revision, zip: zip.toString('base64'), data: data.toString(), digest: hash(data), rev }));
  };
  write(first, 'oldfixture');
  // Only accelerate the five-minute timer. This child can never use the network.
  writeFileSync(preload, `
    import { appendFileSync, readFileSync } from 'node:fs';
    const native = globalThis.setInterval;
    globalThis.setInterval = (fn, delay, ...rest) => native(fn, delay === 300000 ? 120 : delay, ...rest);
    globalThis.fetch = async (url, options) => {
      appendFileSync(${JSON.stringify(requests)}, JSON.stringify({ url, options })+'\\n');
      const { revision, zip, data, digest, rev } = JSON.parse(readFileSync(${JSON.stringify(state)}));
      if (url === '${marker}') return Response.json({revision:rev}, {headers:{'x-mcp-docs-sha256':digest}});
      if (url === '${resources}mcp-docs-v1.json') return new Response(data, {headers:{'x-docs-revision':rev}});
      if (url === '${main}') return new Response(revision);
      if (url === '${archive}' + revision) return new Response(Buffer.from(zip, 'base64'));
      throw Error('Unexpected request');
    };
  `);
  const client = new Client({ name: 'refresh-test', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['--import', preload, 'dist/index.js'], stderr: 'pipe',
    env: { HOME: dir, XDG_CACHE_HOME: dir, MECHANIC_SHOP_DOMAIN: 'fixture-shop.myshopify.com' },
  });
  await client.connect(transport);
  t.after(() => client.close());
  const call = (name, args) => client.callTool({ name, arguments: args });
  const waitForGuide = async name => {
    for (let i = 0; i < 80; i++) {
      const docs = (await client.listResources()).resources;
      const item = docs.find(x => x.name === 'Guide ' + name);
      if (item) {
        assert.equal(docs.length, 2);
        const response = await client.readResource({ uri: item.uri });
        assert.equal(response.contents[0].text, '# Guide ' + name);
        return item.uri;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('Missing new guide ' + name);
  };
  const old = await waitForGuide('oldfixture');
  assert.equal((await call('get_task', { id: 'oldfixture' })).structuredContent.handle, 'oldfixture');
  write(second, 'newfixture');
  await waitForGuide('newfixture');
  await assert.rejects(client.readResource({ uri: old }));
  assert((await call('get_task', { id: 'oldfixture' })).isError);
  assert((await call('get_doc', { id: 'doc:oldfixture.md' })).isError);
  for (const name of ['search_docs', 'search_tasks']) {
    const results = (await call(name, { query: 'newfixture' })).structuredContent.items;
    assert(results.some(x => x.id.includes('newfixture')));
  }
  await call('search_docs', { query: 'private-query-example' });
  const result = await call('refresh_index', {});
  assert.match(result.content[0].text, /Guides: (current|updated).*\nTask library: (current|updated)/);
  const calls = readFileSync(requests, 'utf8');
  assert.doesNotMatch(calls, /private-query-example|fixture-shop|authorization|cookie|newfixture|oldfixture/i);
  assert.equal(calls.split(archive).length - 1, 2);
});

test('matching packaged revisions only need two small requests on first start', async t => {
  const bytes = guides(first, 'same');
  const calls = fake(t, url => url === main ? new Response(second) : docsReply(url, bytes));
  const c = await openCatalog(fallback, temp(t), false, {
    docs: { revision: first, digest: hash(bytes) }, tasks: { revision: second, digest: '' },
  });
  assert.match(await c.refresh(), /Guides: current.*\nTask library: current/);
  assert.deepEqual(calls.sort(), [main, marker].sort());
  assert.equal(c.getStore(), fallback);
});
