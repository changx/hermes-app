// Desktop Session notifications (docs/desktop-notifications.md): which live changes notify, and the foreground rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

const bundle = await build({ entryPoints: [new URL('../src/main/session-notifications.ts', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} }; new Function('module', 'exports', bundle.outputFiles[0].text)(module, module.exports);
const { SessionNotices, showsNotice, NOTICE_BODIES, FAILURE_NEWS_SECONDS } = module.exports;

const START = 1_000_000;
const thread = (id, extra = {}) => ({ id, channelId: 'c1', title: `Title ${id}`, running: false, ...extra });
const page = (id, extra = {}) => ({ id, messages: [], interactions: [], canLoadOlder: false, ...extra });
const kinds = notices => notices.map(n => [n.threadId, n.kind]);

test('a new unread result version notifies once; the first read and old unread Sessions stay silent', () => {
  const n = new SessionNotices(START);
  assert.deepEqual(n.observe({ threads: [thread('a', { completedUnread: true, resultVersion: 3, lastMessageAt: START - 50 }), thread('b', { resultVersion: 1 })] }, START), []);
  // A Session that appears later with an old unread result (next catalogue page, reconnect) is not news.
  assert.deepEqual(n.observe({ threads: [thread('old', { completedUnread: true, resultVersion: 2, lastMessageAt: START - 10 })] }, START + 5), []);
  const done = n.observe({ threads: [thread('a', { completedUnread: true, resultVersion: 4 }), thread('b', { completedUnread: true, resultVersion: 2, origin: 'automation' })] }, START + 10);
  assert.deepEqual(kinds(done), [['a', 'complete'], ['b', 'result']]);
  assert.equal(done[0].title, 'Title a'); assert.equal(done[0].body, NOTICE_BODIES.complete); assert.equal(done[1].body, 'A new result is available.');
  // Same version again, read elsewhere, or a version the user already read: nothing.
  assert.deepEqual(n.observe({ threads: [thread('a', { completedUnread: true, resultVersion: 4 }), thread('b', { completedUnread: false, resultVersion: 2 })] }, START + 20), []);
  assert.deepEqual(n.observe({ threads: [thread('a', { completedUnread: false, resultVersion: 5 })] }, START + 30), []);
  // The Session leaves the list (reconnect) and comes back unchanged: no repeat.
  n.observe({ threads: [] }, START + 40);
  assert.deepEqual(n.observe({ threads: [thread('a', { completedUnread: true, resultVersion: 5 })] }, START + 50), []);
});

test('a new automation Session that arrives with its first result notifies; bridged Sessions never do', () => {
  const n = new SessionNotices(START);
  n.observe({ threads: [] }, START);
  const fresh = n.observe({ threads: [thread('cron', { origin: 'automation', completedUnread: true, resultVersion: 1, lastMessageAt: START + 60 }),
    thread('tg', { external: { platform: 'telegram' }, completedUnread: true, resultVersion: 1, lastMessageAt: START + 60 })] }, START + 61);
  assert.deepEqual(kinds(fresh), [['cron', 'result']]);
  assert.deepEqual(n.observe({ threads: [thread('tg', { external: { platform: 'telegram' }, completedUnread: true, resultVersion: 2 })] }, START + 70), []);
});

test('open pages: new approvals, questions, vault prompts and recent failures notify; what was there at open does not', () => {
  const n = new SessionNotices(START), threads = [thread('p')];
  // Still loading: not a baseline yet.
  assert.deepEqual(n.observe({ threads, sessionPages: [page('p', { loadingMessages: true, interactions: [{ id: 'i0', kind: 'approval', prompt: '', choices: [] }] })] }, START), []);
  assert.deepEqual(n.observe({ threads, sessionPages: [page('p', { interactions: [{ id: 'i0', kind: 'approval', prompt: '', choices: [] }],
    messages: [{ id: 'm0', role: 'user', text: '', toolCalls: [], attachments: [], processing: 'failed', createdAt: START - 1 }] })] }, START), []);
  const later = n.observe({ threads, sessionPages: [page('p', {
    interactions: [{ id: 'i0', kind: 'approval', prompt: '', choices: [] }, { id: 'i1', kind: 'approval', prompt: '', choices: [] }, { id: 'i2', kind: 'clarify', prompt: '', choices: [] }],
    vaultPrompts: [{ id: 'v1', kind: 'code', site: 's', origin: 'o', hint: '' }],
    messages: [{ id: 'm0', role: 'user', text: '', toolCalls: [], attachments: [], processing: 'failed', createdAt: START - 1 },
      { id: 'm1', role: 'user', text: '', toolCalls: [], attachments: [], receiptId: 'r1', receiptState: 'failed', createdAt: START + 100 },
      { id: 'm2', role: 'user', text: '', toolCalls: [], attachments: [], processing: 'failed', createdAt: START + 100 - FAILURE_NEWS_SECONDS - 1 }] })] }, START + 100);
  assert.deepEqual(kinds(later), [['p', 'approval'], ['p', 'input'], ['p', 'input'], ['p', 'failed']]);
  assert.equal(later[0].body, 'Your approval is needed.'); assert.equal(later[3].body, 'Your task needs attention.');
  // The same events again (refetch): nothing. The page closes and opens again: a new baseline.
  const same = { threads, sessionPages: [page('p', { interactions: [{ id: 'i1', kind: 'approval', prompt: '', choices: [] }] })] };
  assert.deepEqual(n.observe(same, START + 110), []);
  assert.deepEqual(n.observe({ threads, sessionPages: [] }, START + 120), []);
  assert.deepEqual(n.observe(same, START + 130), []);
});

test('foreground rule: only the Session on screen in the focused window stays silent', () => {
  const notice = { key: 'k', threadId: 'acct:th_1', kind: 'complete', title: 't', body: 'b' };
  assert.equal(showsNotice(notice, true, ['acct:th_1']), false);
  assert.equal(showsNotice(notice, true, ['acct:th_2']), true);
  assert.equal(showsNotice(notice, true, ['th_1']), true);
  assert.equal(showsNotice(notice, false, ['acct:th_1']), true);
  assert.equal(showsNotice(notice, true, []), true);
});

test('the main process wires notifications: read off the publish path, foreground rule, click opens the Session link', async () => {
  const index = await readFile(new URL('../src/main/index.ts', import.meta.url), 'utf8');
  assert.match(index, /new DesktopConnections\(\(snapshot\) => \{\n  scheduleSessionNotices\(\);/);
  assert.match(index, /showsNotice\(notice, focused, shown\)/);
  assert.match(index, /focusSessionLink\(service\.sessionLink\(notice\.threadId\)\)/);
  const tabs = await readFile(new URL('../src/main/tab-manager.ts', import.meta.url), 'utf8');
  assert.match(tabs, /shownThreadIds\(\): string\[\]/);
});
