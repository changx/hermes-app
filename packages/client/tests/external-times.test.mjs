import test from 'node:test';
import assert from 'node:assert/strict';
import { HermesClient, parseExternalTimes, externalTimedLines } from '../dist/index.js';
import { build } from 'esbuild';
const bundle = await build({ entryPoints: [new URL('../src/chatPresentation.ts', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} }; new Function('module', 'exports', bundle.outputFiles[0].text)(module, module.exports);
const { lineClock } = module.exports;

const local = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime() / 1000;

test('times: valid entries only; none valid is no field', () => {
  assert.deepEqual(parseExternalTimes({ 41: 10, 42: 11.5, x: 1, '-1': 1, 43: '9', 44: true, 45: -1, 46: 1e12, 47: Infinity, ['1'.repeat(16)]: 1 }), { 41: 10, 42: 11.5 });
  for (const bad of [undefined, null, [], [1], 'x', 1, {}, { a: 1 }]) assert.equal(parseExternalTimes(bad), undefined);
});

test('history keeps times on assistant rows only', async () => {
  const sdk = new HermesClient({ token: () => 't', socket: { connect: async () => { throw Error('no socket'); } }, http: { request: async () => ({ status: 200, body: {
    messages: [{ id: 'a', ref_seq: 1, role: 'assistant', text: '#41 ← James: hi', display_kind: 'final', times: { 41: 10, bad: 1 } },
      { id: 'u', ref_seq: 2, role: 'user', text: 'x', times: { 1: 1 } },
      { id: 'b', ref_seq: 3, role: 'assistant', text: '#42 ← James: x', display_kind: 'final', times: 'x' }],
    next_cursor: null, incomplete_turns: [], turn_outcomes: [] } }) } });
  await sdk.history('th_tg0001');
  const [a, u, b] = sdk.messages.get('th_tg0001');
  assert.deepEqual(a.times, { 41: 10 });
  assert.equal(u.times, undefined);
  assert.equal(b.times, undefined);
});

test('timed lines: one part per chat message with its own time; continuation lines stay with their message', () => {
  const text = '— 最近 3 条历史 —  \n#41 ← James: hi  \nsecond line  \n#42 → Jacob: ok  \n#43 ✎ James: edited  \n#44 🗑 deleted';
  assert.deepEqual(externalTimedLines(text, { 41: 100, 42: 200, 43: 300 }), [
    { text: '— 最近 3 条历史 —' }, { text: '#41 ← James: hi  \nsecond line', at: 100 }, { text: '#42 → Jacob: ok', at: 200 },
    { text: '#43 ✎ James: edited', at: 300 }, { text: '#44 🗑 deleted' }]);
  assert.equal(externalTimedLines(text, undefined), undefined);
  assert.equal(externalTimedLines(text, { 99: 1 }), undefined, 'no line has a time: the row stays one text');
  assert.equal(externalTimedLines('plain reply', { 1: 1 }), undefined);
});

test('line clock: time on the row day, date and time on another day, year when not this year', () => {
  const row = local(2026, 12, 14, 9, 0), now = local(2026, 12, 14, 12, 0) * 1000;
  assert.equal(lineClock(local(2026, 12, 14, 8, 5), row, now), '08:05');
  assert.equal(lineClock(local(2026, 12, 13, 23, 59), row, now), '12-13 23:59');
  assert.equal(lineClock(local(2025, 3, 2, 7, 1), row, now), '2025-03-02 07:01');
  assert.equal(lineClock(local(2026, 12, 14, 8, 5), undefined, now), '12-14 08:05');
});
