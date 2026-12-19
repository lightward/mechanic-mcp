// This patch deliberately keeps the published Learn and library snapshot.
// Only extract the three public data files after verifying the archive.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';

const url = 'https://registry.npmjs.org/@lightward/mechanic-mcp/-/mechanic-mcp-0.2.0.tgz';
const sha512 = 'SyhdOaoWgBMhRY7AHd3sKSmNh7brLo7G0KagfY4ornUyoAg5dUXalJeFNZaHKKO8pptgrBmOKTFaz9GepAebeQ==';
const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
if (!response.ok) throw Error('Cannot fetch released data archive');
const input = Buffer.from(await response.arrayBuffer());
if (createHash('sha512').update(input).digest('base64') !== sha512) {
  throw Error('Published MCP integrity mismatch');
}
const dir = new URL('../dist/data/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const name of ['index.json.gz', 'records.json.gz', 'manifest.json']) {
  const data = execFileSync('tar', ['-xzOf', '-', 'package/dist/data/' + name], {
    input, maxBuffer: 8 * 1024 * 1024,
  });
  writeFileSync(new URL(name, dir), data);
}
