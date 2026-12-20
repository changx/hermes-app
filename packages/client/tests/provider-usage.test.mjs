import test from 'node:test';
import assert from 'node:assert/strict';
import { HermesClient, providerUsagePending, providerUsageSummary, usedPercent, resetText } from '../dist/index.js';

const client = reply => {
  const calls = [];
  const sdk = new HermesClient({
    token: () => 'synthetic-device',
    socket: { connect: async () => { throw Error('no socket expected'); } },
    http: { request: async (...args) => { calls.push(args); return reply(...args); } },
  });
  return { sdk, calls };
};
const RESET = '2030-01-02T03:04:05+00:00';
const body = {
  provider: 'anthropic',
  providers: [
    { id: 'anthropic', name: 'Anthropic', windows: [
      { label: 'Current session', used_percent: 27, resets_at: RESET, scope: 'account' },
      { label: 'Current week', used_percent: 44.6, resets_at: null, scope: 'account' }] },
    { id: 'openai-codex', name: 'OpenAI Codex', pending: true },
    { id: 'custom:venice', name: 'Venice' },
    { id: 'pool', name: 'Pool', accounts: [
      { label: null, state: 'limited', resets_at: RESET, windows: [{ label: 'Weekly', used_percent: 100, resets_at: null, scope: 'account' }] },
      { label: 'Work', state: 'ready', resets_at: null, windows: [{ label: 'Weekly', used_percent: 12, resets_at: null, scope: 'model' }] }] },
  ],
};

test('provider usage is enabled only by the server capability', async () => {
  const fresh = client(() => ({ status: 200, body: { protocol: 1, provider_usage: true } })).sdk;
  await fresh.capabilities();
  assert.equal(fresh.supportsProviderUsage, true);
  const old = client(() => ({ status: 200, body: { protocol: 1 } }));
  await old.sdk.capabilities();
  assert.equal(old.sdk.supportsProviderUsage, false);
  assert.equal(await old.sdk.providerUsage(), undefined);
  assert.equal(old.calls.length, 1, 'an old server gets no usage request');
});

test('providerUsage reads every provider', async () => {
  const { sdk, calls } = client(() => ({ status: 200, body }));
  sdk.supportsProviderUsage = true;
  const usage = await sdk.providerUsage();
  assert.deepEqual(calls[0].slice(0, 2), ['GET', '/v1/provider-usage']);
  assert.equal(usage.provider, 'anthropic');
  assert.deepEqual(usage.providers.map(row => [row.id, row.windows.length, row.accounts.length, row.pending]),
    [['anthropic', 2, 0, false], ['openai-codex', 0, 0, true], ['custom:venice', 0, 0, false], ['pool', 0, 2, false]]);
  assert.deepEqual(usage.providers[0].windows[0], { label: 'Current session', usedPercent: 27, resetsAt: Date.parse(RESET), scope: 'account' });
  assert.equal(usage.providers[3].accounts[1].windows[0].scope, 'model');
  assert.equal(providerUsagePending(usage), true);
});

test('providerUsage rejects a reply that does not match', async () => {
  for (const bad of [{}, { providers: 'x' }, { providers: [{ name: 'No id' }] },
    { providers: [{ id: 'a', windows: [{ label: 'W', used_percent: '5' }] }] },
    { providers: [{ id: 'a', windows: [{ label: 'W', used_percent: 5, resets_at: 'soon' }] }] },
    { providers: [{ id: 'a', accounts: [{ state: 'odd', windows: [] }] }] }]) {
    const sdk = client(() => ({ status: 200, body: bad })).sdk;
    sdk.supportsProviderUsage = true;
    await assert.rejects(sdk.providerUsage(), /invalid provider usage/, JSON.stringify(bad));
  }
});

test('the summary is the most used window of the default provider; a pool counts its account with the most room', async () => {
  const { sdk } = client(() => ({ status: 200, body }));
  sdk.supportsProviderUsage = true;
  const usage = await sdk.providerUsage();
  const summary = providerUsageSummary(usage);
  assert.equal(summary.name, 'Anthropic');
  assert.equal(summary.window.label, 'Current week');
  assert.equal(usedPercent(summary.window), 44, 'rounded down');
  assert.equal(providerUsageSummary({ ...usage, provider: 'pool' }).window.usedPercent, 12);
  assert.equal(providerUsageSummary({ ...usage, provider: 'custom:venice' }), undefined);
  assert.equal(providerUsageSummary({ ...usage, provider: '' }), undefined);
});

test('reset times are short and relative within a day', () => {
  const now = Date.parse('2030-01-01T00:00:00Z');
  assert.equal(resetText(null, now), '');
  assert.equal(resetText(now + 45 * 60_000, now), 'Resets in 45m');
  assert.equal(resetText(now + 200 * 60_000, now), 'Resets in 3h 20m');
  assert.equal(resetText(now + 120 * 60_000, now), 'Resets in 2h');
  assert.equal(resetText(now - 1000, now), 'Resets in 0m');
  assert.match(resetText(now + 3 * 86_400_000, now), /^Resets Jan \d, \d{1,2}:00 (AM|PM)$/);
});
