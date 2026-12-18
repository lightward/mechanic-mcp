import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { automationConfig, readAutomation } from '../dist/mcp/automation-access.js';
import { test } from 'node:test';

test('automation access verifies identity, refuses extra data and stops on revocation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'access-check-'));
  const file = join(dir, 'token');
  const shop = 'qa.myshopify.com';
  const saved = globalThis.fetch;
  const input = { kind: 'function', name: 'Synthetic' };
  const config = { shop, file };
  const state = { shop, enabled: true, events: false, runs: false };
  const details = { family: 'payment', condition_count: 2, alternative_count: 0 };
  const identity = { shop: { shopify_domain: shop } };
  const response = { ...state, result: { status: 'found', kind: input.kind, details } };
  const queued = [];
  const calls = [];
  try {
    await writeFile(file, 'private-test-only', { mode: 0o600 });
    assert.equal(automationConfig({}), undefined);
    assert.throws(() => automationConfig({ MECHANIC_AI_ACCESS: 'staging' }));
    globalThis.fetch = async (url, init) => {
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers['X-Mechanic-Shop-Domain'], shop);
      assert.ok(url.startsWith('https://api.mechanic.dev/v1/'));
      calls.push(init);
      return Response.json(queued.shift());
    };
    await assert.rejects(readAutomation(config, { name: 'X', kind: 'event' }));
    assert.equal(calls.length, 0);
    queued.push({ shop: { shopify_domain: 'other.myshopify.com' } });
    await assert.rejects(readAutomation(config));
    assert.equal(calls.length, 1);
    queued.push(identity, { ...state, enabled: false });
    assert.equal((await readAutomation(config, input)).result.status, 'disabled');
    assert.equal(calls.length, 3);
    // Never combine one verified shop with another shop's choice or summary.
    queued.push(identity, { ...state, shop: 'other.myshopify.com' });
    await assert.rejects(readAutomation(config, input));
    queued.push(identity, state, { ...response, shop: 'other.myshopify.com' });
    await assert.rejects(readAutomation(config, input));
    queued.push(identity, { ...state, history: [] });
    await assert.rejects(readAutomation(config));
    const start = calls.length;
    queued.push(identity, state, response);
    assert.deepEqual(await readAutomation(config, input), response);
    assert.equal(calls[start + 2].method, 'POST');
    assert.deepEqual(JSON.parse(calls[start + 2].body), input);
    queued.push(identity, state, { ...response, private: 'not-for-model' });
    await assert.rejects(readAutomation(config, input), /^Error: Automation lookup unavailable/);
    queued.push(identity, { ...state, runs: true });
    await assert.rejects(readAutomation(config));
    assert.equal(queued.length, 0);
  } finally {
    globalThis.fetch = saved;
    await rm(dir, { recursive: true, force: true });
  }
});
