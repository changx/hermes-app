import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { HermesClient, parseThreadExternal, externalTarget, externalLines, replyTargets, replyDraft, sentAnswerId, mergeSentRows } from '../dist/index.js';
const bundle = await build({ entryPoints: [new URL('../src/liveProtocol.ts', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} }; new Function('module', 'exports', bundle.outputFiles[0].text)(module, module.exports);
const { parseCatalogue } = module.exports;

const binding = { source: 'telegram', account: 'jacob', chat_id: '975927515', chat_kind: 'dm' };

test('external binding: a valid value is kept, a malformed value is dropped', () => {
  assert.deepEqual(parseThreadExternal(binding), binding);
  assert.deepEqual(parseThreadExternal({ ...binding, chat_id: '-5138185628', chat_kind: 'group', extra: 1 }), { ...binding, chat_id: '-5138185628', chat_kind: 'group' });
  for (const bad of [undefined, null, 'telegram', [], {}, { ...binding, source: 'Tele gram' }, { ...binding, account: '' }, { ...binding, chat_id: 5 }, { ...binding, chat_id: 'a b' }, { ...binding, chat_kind: 'channel' }])
    assert.equal(parseThreadExternal(bad), undefined);
});

test('Thread rows carry the binding: getThread, catalogue rows and the directory', async () => {
  const thread = { id: 'th_tg0001', project_id: 'p_one', title: 'TG · James', archived: false, external: binding };
  const rows = [thread];
  const sdk = new HermesClient({ token: () => 't', socket: { connect: async () => { throw Error('no socket'); } },
    http: { request: async (method, path) => path === '/v1/capabilities' ? { status: 200, body: { protocol: 1, thread_external: true } } : { status: 200, body: { thread: rows[0] } } } });
  await sdk.capabilities();
  assert.deepEqual((await sdk.getThread('th_tg0001')).external, binding);
  assert.deepEqual(sdk.threads.get('th_tg0001').external, binding);
  // A malformed binding never makes the Thread invalid; it is not kept.
  rows[0] = { ...thread, external: { source: 'telegram' } };
  assert.equal((await sdk.getThread('th_tg0001')).external, undefined);
  assert.equal(sdk.threads.get('th_tg0001').external, undefined);
  // The binding was removed on the server: the directory row loses it.
  rows[0] = thread; await sdk.getThread('th_tg0001');
  rows[0] = { id: 'th_tg0001', project_id: 'p_one', title: 'TG · James', archived: false }; await sdk.getThread('th_tg0001');
  assert.equal(sdk.threads.get('th_tg0001').external, undefined);

  const page = parseCatalogue({ items: [{ kind: 'session', value: { ...thread, running: false } }, { kind: 'session', value: { ...thread, id: 'th_plain', running: false, external: 'bad' } }], next_after: null });
  assert.deepEqual(page.items[0].value.external, binding);
  assert.equal('external' in page.items[1].value, false);
});

test('composer target: the chat name, the service and the account', () => {
  assert.deepEqual(externalTarget(binding, 'TG · James'), { service: 'Telegram', name: 'James', account: 'jacob', group: false,
    label: 'To James on Telegram', sender: 'as jacob', placeholder: 'Message James on Telegram',
    hint: 'Messages you send here go to James on Telegram, from the account jacob.' });
  const group = externalTarget({ ...binding, account: 'nan', chat_kind: 'group' }, '  TG ·  core   team ');
  assert.equal(group.label, 'To core team on Telegram'); assert.equal(group.sender, 'as nan'); assert.equal(group.group, true);
  assert.equal(group.hint, 'Messages you send here go to the group core team on Telegram, from the account nan.');
  assert.equal(externalTarget(binding, 'Renamed by the user').name, 'Renamed by the user');
  assert.equal(externalTarget(binding, 'TG · ').name, 'this chat');
  assert.equal(externalTarget({ ...binding, source: 'signal' }, 'Ann').label, 'To Ann on Signal');
});

test('chat lines: direction, sender, reply mark, edits, deletions and multi-line messages', () => {
  const text = ['#12 ← Authur Morgan: 明天能出 demo 吗？  ', '#13 → Nan: 可以，下午发你  ', '第二行  ', '#14 ← Authur Morgan ↩#13: 好的  ', '#15 ← Authur Morgan: [photo]  ', '#16 ← Bot:  ', '#12 ✎ Authur Morgan: 后天  ', '#11 🗑 deleted'].join('\n');
  assert.deepEqual(externalLines(text), [
    { id: 12, kind: 'in', sender: 'Authur Morgan', text: '明天能出 demo 吗？' },
    { id: 13, kind: 'out', sender: 'Nan', text: '可以，下午发你\n第二行' },
    { id: 14, kind: 'in', sender: 'Authur Morgan', replyTo: 13, text: '好的' },
    { id: 15, kind: 'in', sender: 'Authur Morgan', text: '[photo]' },
    { id: 16, kind: 'in', sender: 'Bot', text: '' },
    { id: 12, kind: 'edit', sender: 'Authur Morgan', text: '后天' },
    { id: 11, kind: 'delete', sender: '', text: '' },
  ]);
  assert.deepEqual(externalLines('⚙ #40 · 结果：已回复 #41 · [side session](hermesapp://session/th_x)'), []);
  assert.deepEqual(externalLines('A normal reply.\n\n#1 is the first item: yes'), []);
});

test('reply targets and the reply prefix', () => {
  const text = '#28 ← James: 离线消息 1  \n#29 ← James: ' + 'x'.repeat(80) + '  \n#28 ✎ James: 改了  \n#30 → Jacob:';
  assert.deepEqual(replyTargets(text), [{ id: 28, label: '#28 James: 离线消息 1' }, { id: 29, label: '#29 James: ' + 'x'.repeat(59) + '…' }, { id: 30, label: '#30 Jacob' }]);
  assert.deepEqual(replyTargets('⚙ #40 · 结果：已回复 #41'), []);
  assert.equal(replyDraft('', 40), '#40 ');
  assert.equal(replyDraft('收到', 40), '#40 收到');
  assert.equal(replyDraft('#12 收到', 40), '#40 收到');
  assert.equal(replyDraft('#12', 40), '#40 ');
  assert.equal(replyDraft('#12abc', 40), '#40 #12abc');
});

test('the answer to a sent input', () => {
  assert.equal(sentAnswerId('✓ 已发送 #39'), 39);
  assert.equal(sentAnswerId('✓ Sent #7\n'), 7);
  for (const other of ['✗ 发送失败：timeout', '✓ 已更新：自动处理 开启\n模型 x', '已发送 #39', '✓ 已发送 #39 again', '#39']) assert.equal(sentAnswerId(other), undefined);
});

const user = (refSeq, text, more = {}) => ({ id: `u${refSeq}`, role: 'user', text, refSeq, ...more });
const direct = (refSeq, text) => ({ id: `d${refSeq}`, role: 'assistant', displayKind: 'direct', text, refSeq });
const chat = (refSeq, text, more = {}) => ({ id: `c${refSeq}`, role: 'assistant', displayKind: 'final', text, refSeq, ...more });

test('a sent input, its answer and the returned line show as one row', () => {
  const rows = [chat(1, '#38 → Jacob: earlier'), user(2, 'v2 直发测试，不用回'), direct(3, '✓ 已发送 #39'), chat(4, '#39 → Jacob: v2 直发测试，不用回'), chat(5, '#40 ← James: 收到了吗')];
  const result = mergeSentRows(rows);
  assert.deepEqual(result.rows.map(row => row.id), ['c1', 'u2', 'c5']);
  assert.equal(result.rows[1].sentId, 39); assert.equal(result.rows[1].text, 'v2 直发测试，不用回');
  assert.equal(result.rows[0], rows[0]); assert.equal(result.rows[2], rows[4]);
  assert.deepEqual([...result.alias], [[3, 2], [4, 2]]);
  assert.deepEqual([...result.merged], [[2, [3, 4]]]);
  // The same input gives the same row objects: memoized rows do not render again.
  const again = mergeSentRows([...rows, chat(6, '#41 ← James: 好')]);
  assert.equal(again.rows[1], result.rows[1]);
});

test('before the returned line arrives the answer is already merged; a row without changes is returned as is', () => {
  const rows = [user(2, 'hi'), direct(3, '✓ 已发送 #39')];
  assert.deepEqual(mergeSentRows(rows).rows.map(row => [row.id, row.sentId]), [['u2', 39]]);
  const plain = [user(1, 'question'), chat(2, 'answer'), direct(3, '✓ 已发送 #5')];
  assert.equal(mergeSentRows(plain).rows, plain);
});

test('queued inputs pair with their answers in order; failures and other commands keep their rows', () => {
  const rows = [user(1, 'one'), user(2, 'two'), direct(3, '✓ 已发送 #50'), direct(4, '✓ 已发送 #51'), chat(5, '#50 → Jacob: one  \n#51 → Jacob: two'),
    user(6, 'three'), direct(7, '✗ 发送失败：timeout'), user(8, '/tg-reply'), direct(9, '自动处理 开启'), user(10, 'four'), direct(11, '✓ 已发送 #52'),
    user(undefined, 'not saved yet', { optimistic: true })];
  const result = mergeSentRows(rows);
  assert.deepEqual(result.rows.map(row => [row.id, row.sentId]), [['u1', 50], ['u2', 51], ['u6', undefined], ['d7', undefined], ['u8', undefined], ['d9', undefined], ['u10', 52], ['uundefined', undefined]]);
  assert.equal(result.alias.get(5), 1);
});

test('an answer after other rows does not claim an older input', () => {
  const rows = [user(1, 'question for the agent'), chat(2, '#9 ← James: hi'), direct(3, '✓ 已发送 #10'), chat(4, '#10 → Jacob: x')];
  assert.equal(mergeSentRows(rows).rows, rows);
});

test('lines of other messages in the same row stay; files keep a row', () => {
  const rows = [user(1, 'mine'), direct(2, '✓ 已发送 #60'), chat(3, '#60 → Jacob: mine  \n#61 ← James: theirs  \nsecond line  \n#62 → Jacob: from my phone'),
    user(4, 'photo text'), direct(5, '✓ 已发送 #63'), chat(6, '#63 → Jacob: photo text', { attachments: [{ id: 'a1' }] })];
  const result = mergeSentRows(rows);
  assert.deepEqual(result.rows.map(row => row.id), ['u1', 'c3', 'u4', 'c6']);
  assert.equal(result.rows[1].text, '#61 ← James: theirs  \nsecond line  \n#62 → Jacob: from my phone');
  assert.equal(result.rows[3].text, ''); assert.equal(result.rows[3].attachments.length, 1);
  assert.equal(result.alias.has(3), false);
  // An older row with the same number above the input is never touched.
  const older = [chat(1, '#70 → Jacob: old'), user(2, 'new'), direct(3, '✓ 已发送 #70')];
  assert.equal(mergeSentRows(older).rows[0], older[0]);
});
