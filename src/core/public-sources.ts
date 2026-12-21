import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';
import { fromBufferPromise } from 'yauzl';
import { z } from 'zod';
import { extractHeadings } from './docs.js';
import { taskRecord } from './tasks.js';
import type { RecordItem } from '../types.js';

// These requests never take a query, token, URL or repository from a tool call.
const learn = 'https://learn.mechanic.dev';
const repo = 'lightward/mechanic-tasks';
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const decoder = new TextDecoder('utf-8', { fatal: true });
const MiB = 1024 * 1024;
export const maxBytes = 8 * MiB;
export const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export type Source = 'docs' | 'tasks';
export interface Snapshot {
  revision: string;
  digest: string;
  records: RecordItem[];
  bytes: Buffer;
}

const guideSet = z.object({
  version: z.literal(1),
  revision: sha,
  guides: z.array(z.object({
    slug: z.string().regex(/^\/(?:[a-z0-9_-]+(?:[./][a-z0-9_-]+)*)?$/),
    content: z.string().startsWith('# '),
  })).min(1).max(5000),
});

const task = z.object({
  name: z.string().min(1),
  docs: z.string(),
  tags: z.array(z.string()).nullish(),
  subscriptions: z.array(z.string()),
  subscriptions_template: z.string(),
  script: z.string(),
  options: z.record(z.string(), z.unknown()),
  online_store_javascript: z.string().nullish(),
  order_status_javascript: z.string().nullish(),
});
const taskSet = z.object({
  revision: sha,
  tasks: z.array(z.object({ handle: z.string().regex(/^[a-z0-9-]+$/), data: task })).min(1).max(5000),
});

export function parseSnapshot(source: Source, bytes: Buffer, expected: string): Snapshot {
  if (bytes.length > maxBytes || hash(bytes) !== expected) throw Error('Invalid public data');
  const json: unknown = JSON.parse(decoder.decode(bytes));
  const records: RecordItem[] = [];
  let revision: string;
  if (source === 'docs') {
    const docs = guideSet.parse(json);
    revision = docs.revision;
    // Published Markdown is plain content. Never interpret front matter as code.
    for (const { slug, content } of docs.guides) {
      const file = slug === '/' ? 'README.md' : slug.slice(1) + '.md';
      const headings = extractHeadings(content);
      if (!headings[0]) throw Error('Missing title');
      records.push({
        id: 'doc:' + file, kind: 'doc', title: headings[0], section: file.split('/')[0],
        path: learn + slug, sourceUrl: learn + slug, tags: [], headings, content,
      });
    }
    if (!records.some(r => r.id === 'doc:README.md')) throw Error('Missing home page');
  } else {
    const library = taskSet.parse(json);
    revision = library.revision;
    for (const { handle, data } of library.tasks) records.push(taskRecord(handle, data));
  }
  if (new Set(records.map(r => r.id)).size !== records.length) throw Error('Duplicate record');
  return { revision, digest: expected, records, bytes };
}

// Never unpack the repository on disk. Keep only the public task fields we use.
export async function readLibrary(bytes: Buffer, revision: string): Promise<Snapshot> {
  const archive = await fromBufferPromise(bytes, { strictFileNames: true, lazyEntries: true });
  const prefix = 'mechanic-tasks-' + sha.parse(revision) + '/tasks/';
  const tasks = [];
  let total = 0;
  try {
    if (archive.comment !== revision || archive.entryCount > 15000) throw Error('Unexpected archive');
    for await (const entry of archive.eachEntry()) {
      if (!entry.fileName.startsWith(prefix) || !entry.fileName.endsWith('.json')) continue;
      const handle = entry.fileName.slice(prefix.length, -5);
      total += entry.uncompressedSize;
      if (!/^[a-z0-9-]+$/.test(handle) || entry.uncompressedSize > MiB || total > maxBytes ||
          (entry.externalFileAttributes >>> 28) === 10) throw Error('Invalid library member');
      const stream = await archive.openReadStreamPromise(entry);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      if (raw.length !== entry.uncompressedSize || zlib.crc32(raw) !== entry.crc32) throw Error('Corrupt task');
      tasks.push({ handle, data: task.parse(JSON.parse(decoder.decode(raw))) });
    }
  } finally {
    archive.close();
  }
  const body = Buffer.from(JSON.stringify({ revision, tasks }));
  return parseSnapshot('tasks', body, hash(body));
}

export class Pause extends Error {
  constructor(readonly until: number) { super('Public source rate limited'); }
}

export async function get(url: string, limit: number, accept = 'application/json') {
  const response = await fetch(url, {
    redirect: 'error', credentials: 'omit', cache: 'no-store',
    headers: { accept, 'user-agent': 'Mechanic-MCP' }, signal: AbortSignal.timeout(15000),
  });
  const { headers, body, status } = response;
  if (status !== 200 || !body || Number(headers.get('content-length')) > limit) {
    await body?.cancel();
    if (status === 429 || status === 403) {
      const retry = Number(headers.get('retry-after')) || 60;
      const reset = Number(headers.get('x-ratelimit-reset')) || 0;
      throw new Pause(Math.min(Date.now() + 3600000, Math.max(Date.now() + retry * 1000, reset * 1000)));
    }
    throw Error('Public source unavailable');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw Error('Response too large');
    }
    chunks.push(value);
  }
  return { bytes: Buffer.concat(chunks), headers };
}

async function docsVersion() {
  const { bytes, headers } = await get(learn + '/docs-version.json', 256);
  const { revision } = z.object({ revision: sha }).strict().parse(JSON.parse(decoder.decode(bytes)));
  return { revision, digest: digest.parse(headers.get('x-mcp-docs-sha256')) };
}

export async function publicRevision(repository: 'lightward/mechanic-tasks' | 'lightward/mechanic-skills') {
  const { bytes } = await get('https://api.github.com/repos/' + repository + '/commits/main', 128, 'application/vnd.github.sha');
  return sha.parse(decoder.decode(bytes).trim());
}

export async function update(source: Source, current?: Pick<Snapshot, 'revision' | 'digest'>): Promise<Snapshot | null> {
  if (source === 'docs') {
    const before = await docsVersion();
    if (current?.revision === before.revision && current.digest === before.digest) return null;
    const { bytes, headers } = await get(learn + '/mcp-docs-v1.json', maxBytes);
    if (headers.get('x-docs-revision') !== before.revision) throw Error('Mixed guide release');
    const snapshot = parseSnapshot(source, bytes, before.digest);
    const after = await docsVersion();
    if (snapshot.revision !== before.revision || after.revision !== before.revision ||
        after.digest !== before.digest) throw Error('Guides changed during download');
    return snapshot;
  }
  const revision = await publicRevision(repo);
  if (revision === current?.revision) return null;
  const { bytes } = await get('https://codeload.github.com/' + repo + '/zip/' + revision, 16 * MiB, 'application/zip');
  const snapshot = await readLibrary(bytes, revision);
  if (await publicRevision(repo) !== revision) throw Error('Library changed during download');
  return snapshot;
}
