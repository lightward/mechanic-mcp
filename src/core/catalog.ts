import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildIndex } from './indexer.js';
import type { DataStore } from './engine.js';
import { maxBytes, parseSnapshot, Pause, update, type Snapshot, type Source } from './public-sources.js';

const sources = ['docs', 'tasks'] as const;
const labels = { docs: 'Guides', tasks: 'Task library' };
type Copies = Partial<Record<Source, Snapshot>>;
type Versions = Partial<Record<Source, Pick<Snapshot, 'revision' | 'digest'>>>;

// Compare the package itself before downloading, including on read-only hosts.
export async function packageVersions(dir: string): Promise<Versions> {
  try {
    const { sources } = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    const versions: Versions = {};
    for (const name of ['docs', 'tasks'] as const) {
      const input = sources?.[name];
      if (input?.repository === 'lightward/mechanic-' + name && /^[a-f0-9]{40}$/.test(input.revision)) {
        versions[name] = { revision: input.revision, digest: input.bundleSha256 ?? '' };
      }
    }
    return versions;
  } catch {
    return {};
  }
}

export async function readCache(dir: string, name: Source | 'writers') {
  try {
    const file = join(dir, name);
    const info = await stat(file);
    if (!info.isFile() || info.size > maxBytes + 65) return;
    const raw = await readFile(file);
    return { bytes: raw.subarray(65), digest: raw.subarray(0, 64).toString() };
  } catch {
    // A missing, stale-format or damaged cache must never prevent offline startup.
    return undefined;
  }
}

async function cached(dir: string, name: Source) {
  const raw = await readCache(dir, name);
  if (raw) {
    try { return parseSnapshot(name, raw.bytes, raw.digest); } catch { return undefined; }
  }
}

export async function save(dir: string, name: Source | 'writers', copy: Pick<Snapshot, 'digest' | 'bytes'>) {
  const tmp = join(dir, name + '.' + randomUUID());
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(tmp, Buffer.concat([Buffer.from(copy.digest + '\n'), copy.bytes]), { flag: 'wx', mode: 0o600 });
    await rename(tmp, join(dir, name));
    return true;
  } catch {
    await unlink(tmp).catch(() => {});
    return false;
  }
}

export async function openCatalog(bundled: DataStore, dir: string, offline: boolean, versions: Versions = {}) {
  let store = bundled;
  const copies: Copies = {};
  const paused = { docs: 0, tasks: 0 };
  let changed: (() => void) | undefined;
  let pending: Promise<string> | undefined;

  // Build before swapping. A request always sees the same records and index.
  function replace(next: Copies) {
    const records = [
      ...(next.docs?.records ?? bundled.records.filter(r => r.kind === 'doc')),
      ...(next.tasks?.records ?? bundled.records.filter(r => r.kind === 'task')),
    ];
    store = { records, index: buildIndex(records), lastIndexed: new Date() };
    Object.assign(copies, next);
  }

  const [docs, tasks] = await Promise.all(sources.map(name => cached(dir, name)));
  if (docs || tasks) replace({ docs, tasks });

  async function check() {
    const next: Copies = {};
    const results = await Promise.all(sources.map(async name => {
      if (offline) return 'offline';
      if (paused[name] > Date.now()) return 'rate limited, using local copy';
      try {
        const copy = await update(name, copies[name] ?? versions[name]);
        if (!copy) return 'current';
        next[name] = copy;
        return 'updated';
      } catch (error) {
        if (error instanceof Pause) {
          paused[name] = error.until;
          return 'rate limited, using local copy';
        }
        return 'unavailable or invalid, using local copy';
      }
    }));
    if (next.docs || next.tasks) {
      replace({ ...copies, ...next });
      if (next.docs) changed?.();
    }
    return (await Promise.all(sources.map(async (name, i) => {
      const copy = next[name];
      const memoryOnly = copy && !await save(dir, name, copy);
      return labels[name] + ': ' + results[i] + (memoryOnly ? ' (memory only)' : '') +
        ' [' + (copies[name]?.revision ?? versions[name]?.revision ?? 'bundled') + ']';
    }))).join('\n');
  }

  return {
    getStore: () => store,
    onDocsChanged: (fn: () => void) => { changed = fn; },
    refresh: () => pending ??= check().finally(() => { pending = undefined; }),
  };
}
