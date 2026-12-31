import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import * as zlib from 'node:zlib';
import { fromBufferPromise } from 'yauzl';
import { z } from 'zod';
import authoring, { type Guide } from '../../vendor/authoring/engine.cjs';
import { get, hash, maxBytes, Pause, publicRevision } from './public-sources.js';
import { readCache, save } from './catalog.js';

const repo = 'lightward/mechanic-skills';
const utf8 = new TextDecoder('utf-8', { fatal: true });
const checksum = (data: unknown) => hash(Buffer.from(JSON.stringify(data)));
type Kind = 'form' | 'function';
const taskSchema = z.object({
  name: z.literal('mechanic-task-writer'), version: z.string().min(1),
  core: z.string().min(1), guide: z.string().min(1),
  references: z.record(z.string().regex(/^[a-z0-9-]+\.md$/), z.string().min(1)),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
type Task = z.infer<typeof taskSchema>;
type Writers = { task: Task; form: (family?: string) => Guide; function: (family?: string) => Guide };
type Files = Map<string, Buffer>;

function taskWriter(data: unknown): Task {
  const { sha256, ...writer } = taskSchema.parse(data);
  writer.references = Object.fromEntries(Object.keys(writer.references).sort().map(k => [k, writer.references[k]]));
  if (checksum(writer) !== sha256 || !writer.guide.includes(writer.core)) throw Error('Invalid Task guide');
  return { ...writer, sha256 };
}

// The builder still reads saved information blocks. Only offer creatable drafts.
function visible(example: unknown) {
  if (!example || typeof example !== 'object' || !('definition' in example) ||
      !example.definition || typeof example.definition !== 'object') throw Error('Invalid Form');
  return !Object.hasOwn(example.definition, 'information');
}

function select(base: Guide, examples: Map<string, unknown>) {
  // Preserve the checksum of the complete source, including legacy examples.
  if (base.name === 'mechanic-form-writer') {
    for (const [key, example] of examples) if (!visible(example)) examples.delete(key);
  }
  const families = [...examples.keys()];
  if (!families.length) throw Error('No starters');
  const preferred = base.name === 'mechanic-form-writer' ? 'basic-form' : 'discount';
  return (family = examples.has(preferred) ? preferred : families[0]): Guide => {
    if (!examples.has(family)) throw Error('Starter unavailable. List the current examples first.');
    return { ...base, example: examples.get(family), families };
  };
}

function bundledGuide(read: (family?: string) => Guide) {
  const base = read();
  const examples = new Map(base.families.map(key => [key, read(key).example]));
  return select(base, examples);
}

export const bundledWriters: Writers = {
  task: taskWriter(JSON.parse(readFileSync(new URL('../../vendor/mechanic-task-writer.json', import.meta.url), 'utf8'))),
  form: bundledGuide(authoring.formWritingGuide),
  function: bundledGuide(authoring.functionWritingGuide),
};

function text(files: Files, path: string) {
  const data = files.get(path);
  if (!data?.length) throw Error('Missing guide file');
  return utf8.decode(data);
}

function skill(files: Files, base: Task | Guide) {
  const source = text(files, base.name + '/SKILL.md');
  const header = source.match(/^---\nname: ([\w-]+)\nmetadata:\n {2}version: "([\w.-]+)"\n[\s\S]*?\n---\n/);
  if (!header || header[1] !== base.name || header[2].split('.')[0] !== base.version.split('.')[0])
    throw Error('Incompatible skill');
  const guide = source.slice(header[0].length).trim();
  const root = base.name + '/references/';
  if (!guide) throw Error('Empty guide');
  for (const [, file] of guide.matchAll(/references\/([\w.-]+\.(?:json|md))/g)) text(files, root + file);
  const refs = [...files.keys()].filter(p => p.startsWith(root)).map(p => p.slice(root.length)).sort();
  return { root, source, guide, refs, version: header[2] };
}

// Only content patches may change during a session. Cache and refresh use
// the same installed reference set, and an accepted patch cannot go backwards.
function taskPatch(version: string) {
  const parts = /^(\d+\.\d+)\.(0|[1-9]\d*)$/.exec(version);
  const base = bundledWriters.task.version;
  if (!parts || parts[1] !== base.slice(0, base.lastIndexOf('.')))
    throw Error('Incompatible Task version');
  return BigInt(parts[2]);
}

function readTask(files: Files, current: Task) {
  const { root, source: guide, refs, version } = skill(files, bundledWriters.task);
  const core = guide.match(/^## Writing and testing a Task\n[\s\S]+?(?=^## )/m)?.[0].trim();
  const references = Object.fromEntries(refs.filter(f => /^[a-z0-9-]+\.md$/.test(f)).map(f => [f, text(files, root + f)]));
  if (!core || Buffer.byteLength(core) > 16 * 1024 || Buffer.byteLength(guide) > 64 * 1024)
    throw Error('Incompatible Task guide');
  const expected = Object.keys(bundledWriters.task.references);
  if (refs.filter(file => file.endsWith('.md')).length !== expected.length || expected.some(file =>
      !references[file]?.trim() || Buffer.byteLength(references[file]) > 64 * 1024))
    throw Error('Incompatible Task references');
  for (const [, file] of guide.matchAll(/references\/([\w.-]+\.md)/g)) {
    if (!Object.hasOwn(references, file)) throw Error('Unknown Task reference');
  }
  const payload = { name: bundledWriters.task.name, version, core, guide, references };
  const task = taskWriter({ ...payload, sha256: checksum(payload) });
  if (task.sha256 !== current.sha256 && taskPatch(version) <= taskPatch(current.version))
    throw Error('Stale Task patch');
  return task;
}

function readPortable(files: Files, kind: Kind) {
  const base = bundledWriters[kind]();
  const { root, guide, version, refs } = skill(files, base);
  const json = (key: string) => JSON.parse(text(files, root + key));
  if (!isDeepStrictEqual(json('schema.json'), base.schema)) throw Error('Update MCP for this schema');
  const examples = new Map<string, unknown>();
  // Match the builder generator's order for the two skills-only Form examples.
  const extra = kind === 'form' ? ['manufacturing-stage.json', 'gift-batch.json'] : [];
  for (const file of [...refs.filter(f => !extra.includes(f)), ...extra.filter(f => refs.includes(f))]) {
    if (!/^[a-z0-9-]+\.json$/.test(file) || file === 'schema.json') continue;
    const example = json(file);
    if (example.format !== 'mechanic/' + kind) throw Error('Unexpected starter type');
    const key = kind === 'form' ? file.slice(0, -5) : example.definition.action.family;
    if (typeof key !== 'string' || !/^[a-z0-9-]+$/.test(key) || examples.has(key)) throw Error('Invalid family');
    examples.set(key, example);
    if (kind === 'form' && !visible(example)) continue;
    const input = JSON.stringify(example);
    const casesFile = (key === 'customer-feedback' ? 'feedback' : key) + '.cases.json';
    const cases = kind === 'form' && refs.includes(casesFile) ? json(casesFile) : undefined;
    const { report } = kind === 'form' ? authoring.validateFormDraft(input, cases) : authoring.validateFunctionDraft(input);
    const checks = kind === 'form' ? report.cases : report.carts;
    if (report.valid !== true || ((cases !== undefined || kind === 'function') &&
        (!Array.isArray(checks) || !checks.length || checks.some(c => c.status !== 'Passed'))))
      throw Error('Incompatible starter');
  }
  const payload = { name: base.name, version, guide, schema: base.schema, examples: Object.fromEntries(examples), next: base.next };
  return select({ ...base, version, guide, sha256: checksum(payload) }, examples);
}

// Mirror the public lock's ordered file fingerprints, including ignored-as-code
// inputs. The only files interpreted below are Markdown and JSON.
const inputs = ['mechanic-task-writer', 'mechanic-form-writer', 'mechanic-function-writer',
  'mechanic-cli', 'scripts/sync-task-writer.mjs'];

function verifySources(files: Files) {
  const digest = createHash('sha256');
  for (const input of inputs) {
    const paths = [...files.keys()].filter(path => path === input || path.startsWith(input + '/'));
    if (!paths.length) throw Error('Incomplete skill release');
    // Node's directory traversal sorts each path component separately.
    paths.sort((a, b) => {
      const right = b.split('/');
      for (const [i, part] of a.split('/').entries()) {
        if (part !== right[i]) return part < right[i] ? -1 : 1;
      }
      return 0;
    });
    for (const path of paths) digest.update(path + '\0').update(createHash('sha256').update(files.get(path)!).digest());
  }
  if (digest.digest('hex') !== JSON.parse(text(files, 'authoring-lock.json')).sources.skills)
    throw Error('Unreviewed skill files');
}

export async function readWriters(bytes: Buffer, expected?: string, current = bundledWriters.task) {
  if (bytes.length > maxBytes) throw Error('Writer archive too large');
  const zip = await fromBufferPromise(bytes, { strictFileNames: true, lazyEntries: true });
  const revision = zip.comment;
  const prefix = 'mechanic-skills-' + revision + '/';
  const files: Files = new Map();
  let total = 0;
  try {
    if (!/^[a-f0-9]{40}$/.test(revision) || (expected && expected !== revision) || zip.entryCount > 1500)
      throw Error('Unexpected skill archive');
    for await (const entry of zip.eachEntry()) {
      if (!entry.fileName.startsWith(prefix) || entry.fileName.endsWith('/')) continue;
      const path = entry.fileName.slice(prefix.length);
      if (path !== 'authoring-lock.json' && !inputs.some(p => path === p || path.startsWith(p + '/'))) continue;
      if (path.split('/').some(p => p.startsWith('.') || p.includes('.test.'))) continue;
      total += entry.uncompressedSize;
      if (files.has(path) || entry.uncompressedSize > 1024 * 1024 || total > maxBytes ||
          (entry.externalFileAttributes >>> 28) === 10) throw Error('Invalid skill entry');
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      if (raw.length !== entry.uncompressedSize || zlib.crc32(raw) !== entry.crc32) throw Error('Corrupt skill entry');
      files.set(path, raw);
    }
  } finally {
    zip.close();
  }
  verifySources(files);
  const writers = { task: readTask(files, current), form: readPortable(files, 'form'), function: readPortable(files, 'function') };
  return { revision, writers };
}

export type WriterSource = Awaited<ReturnType<typeof openWriters>>;
export async function openWriters(dir: string, offline: boolean) {
  let current = { revision: 'bundled', writers: bundledWriters };
  const cached = await readCache(dir, 'writers');
  if (cached && hash(cached.bytes) === cached.digest) {
    try { current = await readWriters(cached.bytes); } catch { /* Revalidate under the installed engine. */ }
  }
  const listeners = new Set<() => void>();
  let paused = 0;
  let pending: Promise<string> | undefined;
  async function check() {
    if (offline) return 'offline';
    if (paused > Date.now()) return 'rate limited, using local copy';
    try {
      const revision = await publicRevision(repo);
      if (revision === current.revision) return 'current';
      const { bytes } = await get('https://codeload.github.com/' + repo + '/zip/' + revision, maxBytes, 'application/zip');
      const next = await readWriters(bytes, revision, current.writers.task);
      if (await publicRevision(repo) !== revision) throw Error('Skill release changed');
      current = next;
      for (const notify of listeners) notify();
      const saved = await save(dir, 'writers', { bytes, digest: hash(bytes) });
      return saved ? 'updated' : 'updated (memory only)';
    } catch (error) {
      if (error instanceof Pause) {
        paused = error.until;
        return 'rate limited, using local copy';
      }
      return 'unavailable or incompatible, using local copy';
    }
  }
  return {
    get: () => current.writers,
    onChange: (fn: () => void) => { listeners.add(fn); },
    refresh: () => pending ??= check().then(status => 'Writing guides: ' + status + ' [' + current.revision + ']')
      .finally(() => { pending = undefined; }),
  };
}
