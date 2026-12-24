// Phone hold (docs/desktop-notifications.md § Phone hold): when the Mac app reports the user present or away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

const bundle = await build({ entryPoints: [new URL('../src/main/presence.ts', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} }; new Function('module', 'exports', bundle.outputFiles[0].text)(module, module.exports);
const { PresenceReporter, userPresent, ACTIVE_IDLE_SECONDS, PRESENT_REPORT_SECONDS } = module.exports;

test('present only with recent input, screen unlocked and the system awake', () => {
  assert.equal(ACTIVE_IDLE_SECONDS, 120);
  assert.equal(userPresent({ idleState: 'active', suspended: false }), true);
  for (const idleState of ['idle', 'locked', 'unknown']) assert.equal(userPresent({ idleState, suspended: false }), false);
  assert.equal(userPresent({ idleState: 'active', suspended: true }), false);
});

test('reports a change at once and repeats present every 30 s; away is sent once', () => {
  const sent = [], reporter = new PresenceReporter(active => sent.push(active));
  const at = (idleState, now) => reporter.update({ idleState, suspended: false }, now);
  at('active', 0); at('active', 10); at('active', 20);
  assert.deepEqual(sent, [true]);
  at('active', PRESENT_REPORT_SECONDS);
  assert.deepEqual(sent, [true, true]);
  at('idle', 35); at('idle', 100); at('locked', 200);
  assert.deepEqual(sent, [true, true, false]);
  at('active', 210);
  assert.deepEqual(sent, [true, true, false, true]);
  reporter.update({ idleState: 'active', suspended: true }, 215);
  assert.deepEqual(sent, [true, true, false, true, false]);
});

test('the main process wires presence: power events, a lock flag, a 10 s check and every connection', async () => {
  const index = await readFile(new URL('../src/main/index.ts', import.meta.url), 'utf8');
  assert.match(index, /locked \? "locked" : powerMonitor\.getSystemIdleState\(ACTIVE_IDLE_SECONDS\)/);
  for (const event of ['suspend', 'resume', 'lock-screen', 'unlock-screen']) assert.match(index, new RegExp(`powerMonitor\\.on\\("${event}"`));
  assert.match(index, /setInterval\(checkPresence, PRESENCE_CHECK_SECONDS \* 1000\)/);
  assert.match(index, /service\.reportPresence\(active\)/);
  const connections = await readFile(new URL('../src/main/connections.ts', import.meta.url), 'utf8');
  assert.match(connections, /reportPresence\(active: boolean\)[^\n]*a\.service\.reportPresence\(active\)/);
});
