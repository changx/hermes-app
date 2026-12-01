import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { recentRows, todoRows } from '../src/recentRows.ts';
import { changeComposer, onComposerFill } from '../src/composerFill.ts';
import { replyDraft } from '../../../packages/client/src/externalChat.ts';

// Bridged sessions (docs/external-chat.md): list rows carry the mark, and Reply changes the draft only.
const now = 2_000_000_000;
const client = threads => ({ isCatalogueReady: true, supportsSessionLabels: true, channels: new Map([['p', { id: 'p', name: 'TG · jacob' }]]), threads: new Map(threads.map(t => [t.id, t])) });
const thread = (id, extra = {}) => ({ id, project_id: 'p', title: id, last_message_at: now - 60, markers: ['todo'], participated: true, ...extra });

test('Recents and Todo rows say which sessions are bridged', () => {
  const c = client([thread('tg', { external: { source: 'telegram', account: 'jacob', chat_id: '1', chat_kind: 'dm' } }), thread('plain')]);
  const sources = [{ slot: 'primary', name: 'home', client: c }];
  assert.deepEqual(recentRows(sources, now).map(r => [r.id, r.external]).sort(), [['plain', undefined], ['tg', 'telegram']]);
  assert.deepEqual(todoRows(sources).map(r => [r.id, r.external]).sort(), [['plain', undefined], ['tg', 'telegram']]);
  assert.equal(recentRows(sources, now).some(r => 'externalAuto' in r), false, 'no state from the bridge: no state on the row');
});

test('Recents and Todo rows carry the auto-reply state of a bridged session', () => {
  const auto = { state: 'on', paused_until: now + 600, on_command: '/tg-reply on', off_command: '/tg-reply off' };
  const c = client([thread('tg', { external: { source: 'telegram', account: 'jacob', chat_id: '1', chat_kind: 'dm', auto_reply: auto } }), thread('plain')]);
  const sources = [{ slot: 'primary', name: 'home', client: c }];
  assert.deepEqual(recentRows(sources, now).map(r => [r.id, r.externalAuto]).sort(), [['plain', undefined], ['tg', auto]]);
  assert.deepEqual(todoRows(sources).map(r => [r.id, r.externalAuto]).sort(), [['plain', undefined], ['tg', auto]]);
});

test('Reply puts the prefix before the draft, tells the mounted page and replaces an earlier prefix', () => {
  const drafts = new Map([['c:t', '收到']]), seen = [];
  const stop = onComposerFill('c:t', text => seen.push(text));
  assert.equal(changeComposer('c:t', draft => replyDraft(draft, 40), drafts), '#40 收到');
  assert.equal(changeComposer('c:t', draft => replyDraft(draft, 12), drafts), '#12 收到');
  assert.deepEqual(seen, ['#40 收到', '#12 收到']);
  stop();
  assert.equal(changeComposer('c:other', draft => replyDraft(draft, 7), drafts), '#7 ');
  assert.equal(seen.length, 2);
});

test('every session list shows the mark, and the session page merges rows only when bridged', () => {
  const src = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
  assert.match(src('ChannelScreens.tsx'), /\{!!item\.external && <ExternalMark auto=\{item\.external\.auto_reply\} \/>\}/, 'Channel list');
  assert.match(src('app/(tabs)/index.tsx'), /\{!!item\.external && <ExternalMark auto=\{item\.externalAuto\} \/>\}/, 'Recents, Todo and search');
  // Screen readers get the state in the row's own label.
  assert.match(src('ChannelScreens.tsx'), /externalMark\(item\.external, Date\.now\(\) \/ 1000\)\.label/);
  assert.match(src('app/(tabs)/index.tsx'), /auto_reply: item\.externalAuto \}, Date\.now\(\) \/ 1000\)\.label/);
  assert.match(src('App.tsx'), /bridged \? mergeSentRows\(rows\) : undefined/);
  assert.match(src('App.tsx'), /const external = sideSource \? undefined : /, 'a side chat is never bridged');
});
