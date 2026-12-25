import test from 'node:test';
import assert from 'node:assert/strict';
import { recentRows, todoRows, searchRecentRows } from '../src/recentRows.ts';
import { fillComposer, onComposerFill } from '../src/composerFill.ts';
import { emptySessionQuery } from '../../../packages/client/src/sessionSearch.ts';

// Side chats (docs/side-chat.md): the phone lists none; they open from the anchor mark or Session options.
const now = 2_000_000_000;
const client = threads => ({ isCatalogueReady: true, supportsSessionLabels: true, channels: new Map([['p', { id: 'p', name: 'Research' }]]), threads: new Map(threads.map(t => [t.id, t])) });
const thread = (id, extra = {}) => ({ id, project_id: 'p', title: id, last_message_at: now - 60, markers: ['todo'], ...extra });

test('Recents, Todo and search never list a side chat', () => {
  const c = client([thread('source'), thread('side', { running: true, side_of: { thread_id: 'source', anchor_ref_seq: 4 } })]);
  const sources = [{ slot: 'primary', name: 'home', client: c }];
  assert.deepEqual(recentRows(sources, now).map(r => r.id), ['source']);
  assert.deepEqual(todoRows(sources).map(r => r.id), ['source']);
  assert.deepEqual(searchRecentRows(sources, { ...emptySessionQuery(), text: 'side' }).map(r => r.id), []);
});

test('A side chat moves its source Session up in Recents and shows its state on the source row', () => {
  const side = (id, ago, extra = {}) => thread(id, { last_message_at: now - ago, markers: [], side_of: { thread_id: 'source', anchor_ref_seq: 4 }, ...extra });
  const c = client([
    thread('source', { last_message_at: now - 3600, markers: [] }), thread('other', { last_message_at: now - 600, markers: [] }),
    side('quiet', 30), side('busy', 900, { running: true }), side('done', 60, { completed_unread: true }), side('gone', 5, { running: true, archived: true }),
  ]);
  const rows = recentRows([{ slot: 'primary', name: 'home', client: c }], now);
  assert.deepEqual(rows.map(r => r.id), ['source', 'other'], 'a running side chat keeps its source with the running rows');
  assert.equal(rows[0].running, false, 'the source itself is not running');
  assert.equal(rows[0].sideRunning, true);
  assert.equal(rows[0].activeAt, now - 30, 'the newest side chat message is the row time');
  assert.deepEqual(rows[0].sides.map(s => [s.id, s.running, s.completedUnread]), [['busy', true, false], ['done', false, true]],
    'running or unread side chats only, running first; archived side chats do not count');
  assert.deepEqual(rows[1].sides, []);

  // Without a running side chat, the newest side chat message alone moves the source up.
  const d = client([thread('source', { last_message_at: now - 3600, markers: [] }), thread('other', { last_message_at: now - 600, markers: [] }), side('quiet', 30)]);
  assert.deepEqual(recentRows([{ slot: 'primary', name: 'home', client: d }], now).map(r => r.id), ['source', 'other']);

  // An old source Session comes back into Recents while its side chat runs.
  const e = client([thread('source', { last_message_at: now - 80 * 3600, markers: [] }), side('busy', 80 * 3600, { running: true })]);
  assert.deepEqual(recentRows([{ slot: 'primary', name: 'home', client: e }], now).map(r => r.id), ['source']);
});

test('Send to main adds the text after the draft and tells the mounted source page', () => {
  const drafts = new Map(), seen = [];
  assert.equal(fillComposer('c:source', 'From side chat [S](hermesapp://session/side):\n\nA', drafts), 'From side chat [S](hermesapp://session/side):\n\nA');
  const stop = onComposerFill('c:source', text => seen.push(text));
  drafts.set('c:source', 'My note  \n');
  assert.equal(fillComposer('c:source', 'B', drafts), 'My note\n\nB');
  assert.deepEqual(seen, ['My note\n\nB']);
  stop();
  fillComposer('c:source', 'C', drafts);
  assert.equal(seen.length, 1, 'a closed page no longer listens');
  assert.equal(drafts.get('c:source'), 'My note\n\nB\n\nC', 'the text waits in the draft');
});
