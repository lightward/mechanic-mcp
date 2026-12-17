import { constants, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod';

const origin = 'https://api-staging.mechanic.dev';
const domain = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/;
export class AuthoringError extends Error {}
export type AuthoringConfig = { shop: string; tokenFile: string };

export function authoringConfig(env = process.env): AuthoringConfig | undefined {
  if (!env.MECHANIC_TASK_AUTHORING) return undefined;
  const shop = env.MECHANIC_SHOP_DOMAIN;
  const tokenFile = env.MECHANIC_API_TOKEN_FILE;
  if (env.MECHANIC_TASK_AUTHORING !== 'staging' || !shop || !domain.test(shop) ||
      !tokenFile || !isAbsolute(tokenFile) || (env.MECHANIC_API_URL && env.MECHANIC_API_URL !== origin)) {
    throw new Error('Task authoring requires staging, an exact myshopify.com domain and an absolute token file path. Check README.');
  }
  return { shop, tokenFile };
}

async function tokenFromFile(file: string) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) || info.size > 4096) throw new Error();
    const token = (await handle.readFile('utf8')).trim();
    if (!/^[\x21-\x7e]+$/.test(token)) throw new Error();
    return token;
  } finally {
    await handle.close();
  }
}

// Never forward server errors, headers or redirects to the model. An error may
// contain a credential, private shop data or an instruction to retry a write.
function failure(response: Response): AuthoringError {
  const status = response.status;
  let hint = 'Check the shop in Mechanic before another attempt.';
  if (status === 400) hint = 'Check the task and synthetic preview examples.';
  if (status === 401 || status === 403) hint = 'Check your staging token and shop access.';
  if (status === 404) hint = 'Authoring is unavailable or the Task was not found.';
  if (status === 409) hint = 'Refresh the Task and repeat preview and review before saving.';
  if (status === 422) hint = 'This shop has reached its saved task limit. Email team@usemechanic.com to request a higher limit.';
  if (status === 429) {
    const delay = response.headers.get('Retry-After');
    hint = delay && /^\d{1,9}$/.test(delay) ? 'Wait ' + delay + ' seconds.' : 'Rate limit reached. Wait before trying again.';
  }
  return new AuthoringError('Mechanic HTTP ' + status + '. ' + hint + ' Do not retry automatically.');
}

const object = z.record(z.string(), z.unknown());
async function send(shop: string, token: string, method: string, path: string, input?: unknown, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(45_000);
  const response = await fetch(origin + path, {
    method, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      Authorization: 'Bearer ' + token, 'X-Mechanic-Shop-Domain': shop,
      Accept: 'application/json', ...(input ? { 'Content-Type': 'application/json' } : {}),
    },
    body: input ? JSON.stringify(input) : undefined,
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw failure(response);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new AuthoringError('Empty staging API response. Check the shop before retrying.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 2_000_000) {
      await reader.cancel();
      throw new AuthoringError('Authoring response too large. Check the shop in Ask Mechanic.');
    }
    chunks.push(value);
  }
  const data = object.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (JSON.stringify(data).includes(token)) throw new AuthoringError('Unexpected staging response. Check the shop in Ask Mechanic.');
  return data;
}

// Verify the same credential that will be used for this request, even when
// the token file changes while the user is reviewing an approval prompt.
export async function request(
  config: AuthoringConfig, action: 'preview' | 'save', input: unknown, signal: AbortSignal,
) {
  const { shop, tokenFile } = config;
  const token = await tokenFromFile(tokenFile).catch(() => {
    throw new AuthoringError('Check the staging token file and its owner-only permissions.');
  });
  const identity = await send(shop, token, 'GET', '/v1/auth/verify', undefined, signal);
  if (!z.object({ shop: z.object({ shopify_domain: z.literal(shop) }) }).safeParse(identity).success) {
    throw new AuthoringError('Could not verify this staging shop. No authoring request was sent.');
  }
  signal.throwIfAborted();
  const data = await send(shop, token, 'POST', '/v1/task_authoring/' + action, input, signal);
  if (data.shop !== shop) throw new AuthoringError('Unexpected staging shop. Check Mechanic before retrying.');
  return data;
}
