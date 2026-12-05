import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { HermesClient, ProtocolError, parseThreadExternal, parseAutoReply, autoReplySwitch, autoReplyCommand, externalMark, externalTarget, externalLines, replyTargets, replyDraft, sentAnswerId, sentAnswerIds, mergeSentRows } from '../dist/index.js';
const bundle = await build({ entryPoints: [new URL('../src/liveProtocol.ts', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} }; new Function('module', 'exports', bundle.outputFiles[0].text)(module, module.exports);
const { parseCatalogue } = module.exports;

import { parseExternalFiles, externalFileCard, externalFileSize, attachmentsWithoutFiles, externalFileVersion, externalFileFailure, ExternalFileFetchError } from '../dist/index.js';
const binding = { source: 'telegram', account: 'jacob', chat_id: '975927515', chat_kind: 'dm' };
const remoteFile = { key: '41', name: '报价单.pdf', size: 2411520, mime: 'application/pdf', command: '/tg-file 41', state: 'remote' };

test('files: tolerant validation drops malformed items, never the message, and preserves file order', async () => {
  const second = { ...remoteFile, key: '42', state: 'fetching' };
  const attached = { ...remoteFile, key: '43', state: 'attached', attachment_id: 'att_document' };
  const failed = { ...remoteFile, key: '44', state: 'failed', error: 'Download timed out' };
  assert.deepEqual(parseExternalFiles([{ ...remoteFile, extra: 1 }, null, second, attached, failed]), [remoteFile, second, attached, failed]);
  assert.deepEqual(parseExternalFiles([remoteFile, { ...remoteFile, name: 'duplicate key' }]), [remoteFile]);
  for (const bad of [null, [], 1, {}, { ...remoteFile, key: 'bad key' }, { ...remoteFile, key: 'x'.repeat(65) },
    { ...remoteFile, name: '../bad.pdf' }, { ...remoteFile, name: 'a\\b.pdf' }, { ...remoteFile, name: '\n' }, { ...remoteFile, name: '.' }, { ...remoteFile, name: 'x'.repeat(181) },
    { ...remoteFile, size: 0.5 }, { ...remoteFile, size: -1 }, { ...remoteFile, size: '1' }, { ...remoteFile, size: Infinity }, { ...remoteFile, size: Number.MAX_SAFE_INTEGER + 1 },
    { ...remoteFile, state: 'unknown' }, { ...remoteFile, state: 'attached' }, { ...remoteFile, state: 'failed' }, { ...remoteFile, error: 1 },
    { ...remoteFile, command: '/tg-file 41\n/model x' }, { ...remoteFile, command: '/tg-file a b c d' }, { ...remoteFile, mime: 'not-a-mime' }, { ...remoteFile, mime: 'app//pdf' }, { ...remoteFile, attachment_id: '../bad' }])
    assert.equal(parseExternalFiles([bad]), undefined, JSON.stringify(bad));
  for (const bad of [undefined, null, {}, 'files', 1, []]) assert.equal(parseExternalFiles(bad), undefined);
  assert.equal(parseExternalFiles(Array.from({ length: 11 }, (_, i) => ({ ...remoteFile, key: String(i) }))).length, 10);
  assert.equal(parseExternalFiles([{ ...remoteFile, size: 0 }])[0].size, 0);
  assert.deepEqual(parseExternalFiles([{ ...failed, name: '🧾'.repeat(180), error: 'First line\nSecond line' }]), [{ ...failed, name: '🧾'.repeat(180), error: 'First line\nSecond line' }]);
  assert.equal(parseExternalFiles([{ ...remoteFile, size: Number.MAX_SAFE_INTEGER }])[0].size, Number.MAX_SAFE_INTEGER);
  const sdk = new HermesClient({ token: () => 't', socket: { connect: async () => { throw Error('no socket'); } }, http: { request: async () => ({ status: 200, body: {
    messages: [{ id: 'm', ref_seq: 1, role: 'assistant', text: '#41 ← James: file', created_at: 1.5, files: [null, remoteFile, { ...remoteFile, key: 'bad', size: '2' }, second] }], next_cursor: null, incomplete_turns: [], turn_outcomes: [] } }) } });
  await sdk.history('th_tg0001');
  assert.deepEqual(sdk.messages.get('th_tg0001')[0].files, [remoteFile, second]);
  assert.equal(sdk.messages.get('th_tg0001')[0].created_at, 1.5);
});

test('files: shared card text, unknown size, attached references and no duplicate attachments', () => {
  assert.deepEqual(externalFileCard(remoteFile), { state: 'remote', action: 'Download' });
  assert.deepEqual(externalFileCard({ ...remoteFile, command: undefined }), { state: 'too_large', status: 'Too large for the App' });
  assert.deepEqual(externalFileCard({ ...remoteFile, state: 'fetching' }), { state: 'fetching', status: 'Downloading…' });
  assert.deepEqual(externalFileCard(remoteFile, true), { state: 'fetching', status: 'Downloading…' });
  assert.deepEqual(externalFileCard({ ...remoteFile, state: 'failed', error: 'Expired' }), { state: 'failed', status: 'Expired', action: 'Retry' });
  assert.deepEqual(externalFileCard(remoteFile, false, 'Unavailable'), { state: 'failed', status: 'Unavailable', action: 'Retry' });
  const file = { ...remoteFile, state: 'attached', attachment_id: 'att_document' };
  assert.deepEqual(externalFileCard(file, true, 'late failure'), { state: 'attached', status: 'Attached' });
  assert.equal(externalFileCard({ ...file, state: 'failed', error: 'Expired', command: undefined }).action, undefined);
  const attachments = [{ id: 'att_photo' }, { id: 'att_document' }];
  assert.deepEqual(attachmentsWithoutFiles(attachments, [file]), [attachments[0]]);
  assert.equal(attachmentsWithoutFiles(attachments, [remoteFile]), attachments);
  assert.equal(attachmentsWithoutFiles(attachments), attachments);
  assert.deepEqual([0, 4, 1024, 2411520, 2 * 1024 ** 3].map(externalFileSize), ['Size unknown', '4 B', '1 KB', '2.3 MB', '2 GB']);
  assert.equal(externalFileVersion(remoteFile), externalFileVersion({ ...remoteFile, name: 'renamed.pdf' }));
  assert.notEqual(externalFileVersion(remoteFile), externalFileVersion({ ...remoteFile, state: 'fetching' }));
  assert.equal(externalFileFailure(new ExternalFileFetchError('File expired')), 'File expired');
  assert.equal(externalFileFailure(new Error('HTTP 403 /private/path')), 'The file could not be downloaded. Try again.');
});

test('files: a download submits one hidden command, waits for its receipt, reports refusal and allows a retry', async () => {
  const requests = []; let state = 'running', polls = 0, replies = ['✓ Saved'];
  const sdk = new HermesClient({ token: () => 't', socket: { connect: async () => { throw Error('no socket'); } }, http: { request: async (method, path, token, body) => {
    requests.push([method, path, body]);
    if (method === 'POST') return { status: 202, body: { receipt: { id: 'rc_file', state } } };
    return { status: 200, body: { receipt: { id: 'rc_file', state: ++polls < 2 ? 'running' : 'completed', replies } } };
  } } });
  sdk.threads.set('th_tg0001', { id: 'th_tg0001', project_id: 'p', title: 'TG · James', archived: false, external: binding });
  const message = { id: 'm', ref_seq: 1, role: 'assistant', text: 'file', files: [remoteFile] };
  sdk.messages.set('th_tg0001', [message]);
  await sdk.fetchExternalFile('th_tg0001', '/tg-file 41', 'file_1');
  assert.deepEqual(requests, [['POST', '/v1/threads/th_tg0001/messages', { client_message_id: 'file_1', text: '/tg-file 41', automated: true, hidden: true }],
    ['GET', '/v1/receipts/rc_file', undefined], ['GET', '/v1/receipts/rc_file', undefined]]);
  assert.equal(sdk.receipts.size, 0); assert.equal(sdk.messages.get('th_tg0001')[0], message, 'the client never mutates server state or inserts chat rows');
  replies = ['Some progress', '  ✗ File expired']; polls = 2;
  await assert.rejects(sdk.fetchExternalFile('th_tg0001', '/tg-file 41', 'file_2'), error => error instanceof ExternalFileFetchError && error.message === 'File expired');
  state = 'completed'; replies = ['✓ Saved'];
  message.files = [{ ...remoteFile, state: 'failed', error: 'File expired' }];
  await sdk.fetchExternalFile('th_tg0001', '/tg-file 41', 'file_3');
  assert.equal(requests.at(-1)[2].text, '/tg-file 41');
  state = 'failed';
  await assert.rejects(sdk.fetchExternalFile('th_tg0001', '/tg-file 41', 'file_4'), /did not complete/);
  state = 'running';
  const controller = new AbortController();
  const waiting = sdk.fetchExternalFile('th_tg0001', '/tg-file 41', 'file_5', controller.signal); controller.abort(new Error('test abort'));
  await assert.rejects(waiting, /abort/);
});

test('files: unknown commands, missing declarations, wrong Threads, normal/side chats and non-fetchable files send nothing', async () => {
  const requests = [];
  const sdk = new HermesClient({ token: () => 't', socket: { connect: async () => { throw Error('no socket'); } }, http: { request: async (...args) => { requests.push(args); throw Error('must not send'); } } });
  const thread = { id: 'th_tg0001', project_id: 'p', title: 'TG · James', archived: false, external: binding };
  sdk.threads.set(thread.id, thread);
  const row = file => [{ id: 'm', ref_seq: 1, role: 'assistant', text: 'file', files: [file] }];
  sdk.messages.set(thread.id, row(remoteFile));
  for (const [id, command, request] of [[thread.id, '/model x', 'file_1'], ['th_other', '/tg-file 41', 'file_1'], [thread.id, '/tg-file 41', 'bad id']])
    await assert.rejects(sdk.fetchExternalFile(id, command, request), /invalid file download/);
  for (const state of ['fetching', 'attached']) {
    sdk.messages.set(thread.id, row({ ...remoteFile, state }));
    await assert.rejects(sdk.fetchExternalFile(thread.id, '/tg-file 41', 'file_1'), /invalid file download/);
  }
  sdk.messages.set(thread.id, row(remoteFile));
  for (const value of [{ ...thread, external: undefined }, { ...thread, side_of: { thread_id: 'th_main', anchor_ref_seq: 1 } }]) {
    sdk.threads.set(thread.id, value);
    await assert.rejects(sdk.fetchExternalFile(thread.id, '/tg-file 41', 'file_1'), /invalid file download/);
  }
  assert.deepEqual(requests, []);
});

test('files: the echo of an App send goes with its files; the input row shows the upload', () => {
  const rows = [{ role: 'user', text: 'mine', refSeq: 1, attachments: [{ id: 'upload' }] }, { role: 'assistant', displayKind: 'direct', text: '✓ Sent #41', refSeq: 2 },
    { role: 'assistant', displayKind: 'final', text: '#41 → Jacob: mine', refSeq: 3, files: [remoteFile] }];
  const result = mergeSentRows(rows);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].sentId, 41); assert.equal(result.alias.get(3), 1);
});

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

const auto = { state: 'on', on_command: '/tg-reply on', off_command: '/tg-reply off' };

test('auto-reply state: a valid value is kept; a malformed value leaves the Thread bridged without the switch', () => {
  assert.deepEqual(parseAutoReply(auto), auto);
  assert.deepEqual(parseAutoReply({ ...auto, state: 'off', paused_until: 1796108203, extra: 1 }), { ...auto, state: 'off', paused_until: 1796108203 });
  assert.deepEqual(parseAutoReply({ ...auto, paused_until: null }), auto);
  for (const bad of [undefined, null, 'on', [], {}, { ...auto, state: 'paused' }, { ...auto, on_command: 'tg-reply on' }, { ...auto, on_command: '/tg-reply on\n/model x' },
    { ...auto, off_command: '/tg-reply on' }, { ...auto, off_command: 5 }, { ...auto, on_command: '/tg-reply a b c d' }])
    assert.equal(parseAutoReply(bad), undefined);
  assert.deepEqual(parseAutoReply({ ...auto, paused_until: '1796108203' }), auto, 'a bad pause time is dropped, the switch stays');
  assert.deepEqual(parseThreadExternal({ ...binding, auto_reply: auto }), { ...binding, auto_reply: auto });
  assert.deepEqual(parseThreadExternal({ ...binding, auto_reply: { state: 'x' } }), binding);
});

test('auto-reply switch: on, off, paused and a pause that ended', () => {
  const clock = seconds => `T${seconds}`;
  assert.deepEqual(autoReplySwitch(auto, 100, clock), { mode: 'on', label: 'Auto-reply on', status: 'Auto-reply is on. The agent handles new messages in this chat.', action: 'turn auto-reply off', next: 'off' });
  assert.deepEqual(autoReplySwitch({ ...auto, state: 'off' }, 100, clock), { mode: 'off', label: 'Auto-reply off', status: 'Auto-reply is off. Nobody answers this chat for you.', action: 'turn auto-reply on', next: 'on' });
  assert.deepEqual(autoReplySwitch({ ...auto, paused_until: 1900 }, 100, clock), { mode: 'paused', label: 'Auto-reply paused', until: 'until T1900',
    status: 'Auto-reply is paused until T1900, because you sent a message to this chat.', action: 'resume auto-reply now', next: 'on', endsIn: 1800 });
  assert.equal(autoReplySwitch({ ...auto, paused_until: 1900 }, 1900, clock).mode, 'on', 'the pause ends at its time without a new row');
  assert.equal(autoReplySwitch({ ...auto, state: 'off', paused_until: 1900 }, 100, clock).mode, 'off', 'off is never shown as paused');
  assert.match(autoReplySwitch({ ...auto, paused_until: 1796108203 }, 1796108000).until, /^until \d\d:\d\d$/);
});

const modes = [{ id: 'off', label: 'Off', command: '/tg-reply off' }, { id: 'decide', label: 'When needed', command: '/tg-reply decide' },
  { id: 'mentions', label: 'When mentioned', command: '/tg-reply mentions' }, { id: 'all', label: 'Every message', command: '/tg-reply all' }];
const modal = { ...auto, mode: 'decide', modes };

test('reply modes: kept when valid; a malformed list leaves the plain on/off switch', () => {
  assert.deepEqual(parseAutoReply(modal), modal);
  assert.deepEqual(parseAutoReply({ ...modal, modes: [...modes.slice(0, 1), { ...modes[1], extra: 1 }] }), { ...auto, mode: 'decide', modes: modes.slice(0, 2) }, 'extra fields are dropped');
  for (const bad of [{ ...auto, mode: 'decide' }, { ...auto, modes }, { ...modal, mode: 'never' }, { ...modal, modes: modes.slice(0, 1) },
    { ...modal, modes: [...modes, ...modes].map((m, i) => ({ ...m, id: `m${i}`, command: `/x m${i}` })) },
    { ...modal, modes: [modes[0], { ...modes[1], command: modes[0].command }] }, { ...modal, modes: [modes[0], { ...modes[1], id: 'off' }] },
    { ...modal, modes: [modes[0], { ...modes[1], id: 'Decide' }] }, { ...modal, modes: [modes[0], { ...modes[1], label: ' ' }] },
    { ...modal, modes: [modes[0], { ...modes[1], label: 'x'.repeat(41) }] }, { ...modal, modes: [modes[0], { ...modes[1], command: 'tg-reply decide' }] },
    { ...modal, modes: [modes[0], null] }, { ...modal, modes: 'off' }])
    assert.deepEqual(parseAutoReply(bad), auto);
  assert.equal(autoReplyCommand(modal, 'all'), '/tg-reply all');
  assert.equal(autoReplyCommand(modal, true), '/tg-reply on');
  assert.equal(autoReplyCommand(modal, false), '/tg-reply off');
  assert.equal(autoReplyCommand(modal, 'never'), undefined);
  assert.equal(autoReplyCommand(auto, 'decide'), undefined, 'a bridge without modes has no mode commands');
});

test('reply modes: the switch names the mode and offers the menu', () => {
  const clock = seconds => `T${seconds}`;
  const choices = current => modes.map(m => ({ id: m.id, label: m.label, current: m.id === current }));
  const action = 'choose when the agent prepares replies';
  assert.deepEqual(autoReplySwitch(modal, 100, clock), { mode: 'on', label: 'Assist: when needed', status: 'Assist is on: when needed. The agent prepares suggested replies; only you send them.', action, next: 'off', choices: choices('decide') });
  assert.deepEqual(autoReplySwitch({ ...modal, mode: 'all' }, 100, clock).label, 'Assist: every message');
  assert.deepEqual(autoReplySwitch({ ...modal, state: 'off', mode: 'off' }, 100, clock), { mode: 'off', label: 'Assist off', status: 'Assist is off. The agent prepares no replies for this chat.', action, next: 'on', choices: choices('off') });
  assert.deepEqual(autoReplySwitch({ ...modal, paused_until: 1900 }, 100, clock), { mode: 'paused', label: 'Assist paused', until: 'until T1900',
    status: 'Assist (when needed) is paused until T1900, because you sent a message to this chat.', action, next: 'on', endsIn: 1800, choices: choices('decide') });
  assert.equal(autoReplySwitch({ ...modal, paused_until: 1900 }, 1900, clock).label, 'Assist: when needed', 'the pause ends at its time');
  assert.deepEqual(externalMark({ ...binding, auto_reply: modal }, 100, clock), { label: 'Telegram chat, assist: when needed', mode: 'on' });
});

test('list mark: the chat, and the auto-reply state when the bridge reports it', () => {
  const clock = seconds => `T${seconds}`;
  assert.deepEqual(externalMark(binding, 100, clock), { label: 'Telegram chat' });
  assert.deepEqual(externalMark({ ...binding, auto_reply: auto }, 100, clock), { label: 'Telegram chat, auto-reply on', mode: 'on' });
  assert.deepEqual(externalMark({ ...binding, auto_reply: { ...auto, state: 'off' } }, 100, clock), { label: 'Telegram chat, auto-reply off', mode: 'off' });
  assert.deepEqual(externalMark({ ...binding, auto_reply: { ...auto, paused_until: 1900 } }, 100, clock), { label: 'Telegram chat, auto-reply paused until T1900', mode: 'paused', endsIn: 1800 });
  assert.deepEqual(externalMark({ ...binding, auto_reply: { ...auto, paused_until: 1900 } }, 1900, clock), { label: 'Telegram chat, auto-reply on', mode: 'on' });
  assert.equal(externalMark({ ...binding, source: 'signal', auto_reply: auto }, 100).label, 'Signal chat, auto-reply on');
});

test('the switch submits the declared command hidden and waits until it ran; the state arrives on the Thread row', async () => {
  const thread = { id: 'th_tg0001', project_id: 'p_one', title: 'TG · James', archived: false, external: { ...binding, auto_reply: auto } };
  const requests = []; let row = thread, polls = 0, replies = ['✓ 已更新：自动处理 关闭'];
  const sdk = new HermesClient({ token: () => 't', socket: { connect: async () => { throw Error('no socket'); } },
    http: { request: async (method, path, _token, body) => {
      if (path === '/v1/capabilities') return { status: 200, body: { protocol: 1, thread_external: true } };
      requests.push([method, path, body]);
      if (method === 'POST') return { status: 202, body: { receipt: { id: 'rc_1', client_message_id: body.client_message_id, thread_id: 'th_tg0001', state: 'running', durable: true, hidden: true } } };
      if (path === '/v1/receipts/rc_1') return { status: 200, body: { receipt: { id: 'rc_1', state: ++polls < 2 ? 'running' : 'completed', hidden: true, replies } } };
      return { status: 200, body: { thread: row } };
    } } });
  await sdk.capabilities();
  await assert.rejects(sdk.switchAutoReply('th_tg0001', false, 'sw_1'), ProtocolError, 'an unknown Thread has no switch');
  assert.deepEqual(requests, []);
  await sdk.getThread('th_tg0001'); requests.length = 0;
  await sdk.switchAutoReply('th_tg0001', false, 'sw_1');
  assert.deepEqual(requests[0], ['POST', '/v1/threads/th_tg0001/messages', { client_message_id: 'sw_1', text: '/tg-reply off', automated: true, hidden: true }]);
  assert.deepEqual(requests.slice(1).map(([method, path]) => [method, path]), [['GET', '/v1/receipts/rc_1'], ['GET', '/v1/receipts/rc_1']]);
  assert.equal(sdk.receipts.has('rc_1'), false, 'the switch is not a message of the Session');
  // The bridge wrote the new state: the row carries it.
  row = { ...thread, external: { ...binding, auto_reply: { ...auto, state: 'off' } } }; await sdk.getThread('th_tg0001');
  assert.equal(sdk.threads.get('th_tg0001').external.auto_reply.state, 'off');
  requests.length = 0; polls = 5;
  await sdk.switchAutoReply('th_tg0001', true, 'sw_2');
  assert.equal(requests[0][2].text, '/tg-reply on');
  // The bridge could not change the state.
  replies = ['✗ 设置失败：daemon is not running']; polls = 5;
  await assert.rejects(sdk.switchAutoReply('th_tg0001', true, 'sw_3'), /switch refused/);
  await assert.rejects(sdk.switchAutoReply('th_tg0001', true, 'bad id'), /invalid switch/);
  // A bridge with reply modes: a mode id submits that mode's command; an unknown mode sends nothing.
  replies = ['✓ 已更新：回复模式：每批消息都处理']; polls = 5;
  row = { ...thread, external: { ...binding, auto_reply: modal } }; await sdk.getThread('th_tg0001'); requests.length = 0;
  await sdk.switchAutoReply('th_tg0001', 'all', 'sw_5');
  assert.deepEqual(requests[0][2], { client_message_id: 'sw_5', text: '/tg-reply all', automated: true, hidden: true });
  requests.length = 0;
  await assert.rejects(sdk.switchAutoReply('th_tg0001', 'never', 'sw_6'), /invalid switch/);
  assert.deepEqual(requests, []);
  // A binding without the state: no switch.
  row = thread && { ...thread, external: binding }; await sdk.getThread('th_tg0001'); requests.length = 0;
  await assert.rejects(sdk.switchAutoReply('th_tg0001', true, 'sw_4'), /invalid switch/);
  assert.deepEqual(requests, []);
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
  assert.deepEqual(sentAnswerIds('✓ 已发送 2 个文件 #122 #123'), [122, 123]);
  assert.equal(sentAnswerId('✓ 已发送 2 个文件 #122 #123'), 123);
  assert.deepEqual(sentAnswerIds('✓ 已发送 #39'), [39]);
  for (const other of ['✓ 已发送 #39 again #40 x', '✗ 发送失败：x；已发出 #40、#41', '#1 #2']) assert.equal(sentAnswerIds(other), undefined);
});

test('a send of several messages hides every echo, also echoes with attachments and files; other echoes stay complete', () => {
  const rows = [user(1, '主话题附件测试', { attachments: [{ id: 'up1' }, { id: 'up2' }] }), direct(2, '✓ 已发送 2 个文件 #122 #123'),
    chat(3, '#122 → Jacob: 主话题附件测试 [photo]', { attachments: [{ id: 'a122' }] }),
    chat(4, '#123 → Jacob: [file: 测试文档.pdf · 45 B]', { attachments: [{ id: 'a123' }], files: [{ key: '123', name: '测试文档.pdf', size: 45, state: 'attached' }] }),
    chat(5, '#124 → Jacob: 从 agent 发的 [file: b.pdf · 1 KB]', { files: [{ key: '124', name: 'b.pdf', size: 1024, state: 'attached' }] })];
  const result = mergeSentRows(rows);
  assert.deepEqual(result.rows.map(row => [row.id, row.sentId]), [['u1', 122], ['c5', undefined]]);
  assert.equal(result.rows[1], rows[4]);
  assert.deepEqual([...result.alias], [[2, 1], [3, 1], [4, 1]]);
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

test('lines of other messages in the same row stay; an echo with only its files goes', () => {
  const rows = [user(1, 'mine'), direct(2, '✓ 已发送 #60'), chat(3, '#60 → Jacob: mine  \n#61 ← James: theirs  \nsecond line  \n#62 → Jacob: from my phone'),
    user(4, 'photo text'), direct(5, '✓ 已发送 #63'), chat(6, '#63 → Jacob: photo text', { attachments: [{ id: 'a1' }] })];
  const result = mergeSentRows(rows);
  assert.deepEqual(result.rows.map(row => row.id), ['u1', 'c3', 'u4']);
  assert.equal(result.rows[1].text, '#61 ← James: theirs  \nsecond line  \n#62 → Jacob: from my phone');
  assert.equal(result.alias.has(3), false); assert.equal(result.alias.get(6), 4);
  // An older row with the same number above the input is never touched.
  const older = [chat(1, '#70 → Jacob: old'), user(2, 'new'), direct(3, '✓ 已发送 #70')];
  assert.equal(mergeSentRows(older).rows[0], older[0]);
});

// Assist mode (tg-userbot docs/design.md §10.12; plugin `external_message_actions`, `thread_external_suggestion`).
import { parseExternalActions, externalActionView, externalActionVersion, externalActionFailure, externalSuggestion, ExternalActionError } from '../dist/index.js';
const send = { key: 'send', label: 'Send to Telegram', command: '/tg-draft send 7', style: 'primary', state: 'ready' };
const drop = { key: 'drop', label: 'Dismiss', command: '/tg-draft drop 7', style: 'default', state: 'ready' };

test('actions: tolerant validation keeps good buttons in order and drops bad ones one by one', () => {
  assert.deepEqual(parseExternalActions([{ ...send, extra: 1 }, null, { ...drop, style: undefined }]), [send, drop]);
  assert.deepEqual(parseExternalActions([send, { ...drop, key: 'send' }, { ...drop, command: '/tg-draft send 7' }]), [send], 'keys and commands are unique');
  for (const bad of [{ ...send, key: 'bad key' }, { ...send, label: '' }, { ...send, label: ' Send' }, { ...send, label: 'x'.repeat(41) }, { ...send, label: 'a\nb' },
    { ...send, command: 'tg-draft send 7' }, { ...send, command: '/tg-draft send 7\n/model x' }, { ...send, style: 'danger' }, { ...send, state: 'gone' },
    { ...send, note: '' }, { ...send, note: 'x'.repeat(201) }, { ...send, note: 'a\u0007b' }])
    assert.equal(parseExternalActions([bad]), undefined, JSON.stringify(bad));
  for (const bad of [undefined, null, {}, 'actions', []]) assert.equal(parseExternalActions(bad), undefined);
  assert.equal(parseExternalActions(Array.from({ length: 6 }, (_, i) => ({ ...send, key: `k${i}`, command: `/tg-draft send ${i}` }))).length, 4);
  assert.equal(parseExternalActions([{ ...send, state: 'done', note: '已发送 #45\nok' }])[0].note, '已发送 #45\nok');
});

test('actions: what each state shows; the device wait and error never outlive a server change', () => {
  assert.deepEqual(externalActionView(send), { kind: 'button', busy: false, failed: false });
  assert.deepEqual(externalActionView(send, true), { kind: 'button', busy: true, failed: false });
  assert.deepEqual(externalActionView({ ...send, state: 'running' }), { kind: 'button', busy: true, failed: false });
  assert.deepEqual(externalActionView({ ...send, state: 'done', note: '已发送 #45' }), { kind: 'note', busy: false, failed: false, note: '已发送 #45' });
  assert.deepEqual(externalActionView({ ...send, state: 'done' }), { kind: 'none', busy: false, failed: false });
  assert.deepEqual(externalActionView({ ...send, state: 'failed', note: '发送失败：FloodWait' }), { kind: 'button', busy: false, failed: true, note: '发送失败：FloodWait' });
  assert.deepEqual(externalActionView(send, false, 'The chat is gone'), { kind: 'button', busy: false, failed: true, note: 'The chat is gone' });
  assert.deepEqual(externalActionView({ ...send, state: 'hidden', note: '已过时：有了新的建议' }), { kind: 'note', busy: false, failed: false, note: '已过时：有了新的建议' });
  assert.deepEqual(externalActionView({ ...drop, state: 'hidden' }), { kind: 'none', busy: false, failed: false });
  assert.deepEqual(externalActionView({ ...send, state: 'done', note: 'x' }, true, 'late'), { kind: 'note', busy: false, failed: false, note: 'x' }, 'a finished action ignores a late local state');
  assert.equal(externalActionVersion(send), externalActionVersion({ ...send, label: 'Send' }));
  assert.notEqual(externalActionVersion(send), externalActionVersion({ ...send, state: 'running' }));
  assert.equal(externalActionFailure(new ExternalActionError('建议 #7 已过时')), '建议 #7 已过时');
  assert.equal(externalActionFailure(new Error('socket hang up')), 'That did not work. Try again.');
});

test('actions: history keeps them; runExternalAction submits a declared ready/failed command hidden and reads the answer', async () => {
  let state = 'running', polls = 1, replies = ['✓ 已发送 #45'];
  const requests = [];
  const sdk = new HermesClient({ token: () => 't', socket: { connect: async () => { throw Error('no socket'); } }, http: { request: async (method, path, _token, body) => {
    requests.push([method, path, body]);
    if (method === 'POST') return { status: 202, body: { receipt: { id: 'rc_act', state: 'queued' } } };
    return { status: 200, body: { receipt: { id: 'rc_act', state: polls-- > 0 ? state : 'completed', replies } } };
  } } });
  const side = { id: 'th_side1', project_id: 'p', title: '自动处理 · James', archived: false, side_of: { thread_id: 'th_tg0001', anchor_ref_seq: 3 } };
  sdk.threads.set(side.id, side);
  const card = { id: 'm', ref_seq: 9, role: 'assistant', text: '📝 建议回复 #7\n好的', actions: [send, drop] };
  sdk.messages.set(side.id, [card]);
  await sdk.runExternalAction(side.id, '/tg-draft send 7', 'act_1');
  assert.deepEqual(requests, [['POST', '/v1/threads/th_side1/messages', { client_message_id: 'act_1', text: '/tg-draft send 7', automated: true, hidden: true }],
    ['GET', '/v1/receipts/rc_act', undefined], ['GET', '/v1/receipts/rc_act', undefined]]);
  assert.equal(sdk.messages.get(side.id)[0], card, 'the client never changes the action state itself');
  replies = ['✗ 发送失败：ValueError: 建议 #7 已过时']; polls = 0;
  await assert.rejects(sdk.runExternalAction(side.id, '/tg-draft send 7', 'act_2'), error => error instanceof ExternalActionError && error.message === '发送失败：ValueError: 建议 #7 已过时');
  card.actions = [{ ...send, state: 'failed', note: 'x' }, drop]; replies = [];
  await sdk.runExternalAction(side.id, '/tg-draft send 7', 'act_3');
  const before = requests.length;
  for (const [id, command, request, actions] of [[side.id, '/tg-draft send 8', 'act_4', [send]], ['th_other', '/tg-draft send 7', 'act_4', [send]], [side.id, '/tg-draft send 7', 'bad id', [send]],
    [side.id, '/tg-draft send 7', 'act_4', [{ ...send, state: 'running' }]], [side.id, '/tg-draft send 7', 'act_4', [{ ...send, state: 'done' }]], [side.id, '/tg-draft send 7', 'act_4', [{ ...send, state: 'hidden' }]]]) {
    card.actions = actions;
    await assert.rejects(sdk.runExternalAction(id, command, request), /invalid message action/);
  }
  assert.equal(requests.length, before, 'nothing undeclared or not runnable is sent');
});

test('suggestion entry: parsed from auto_reply, dropped when malformed, labelled by count', () => {
  const auto = { state: 'on', on_command: '/tg-reply on', off_command: '/tg-reply off' };
  const external = parseThreadExternal({ ...binding, auto_reply: { ...auto, suggestion: { count: 1, thread_id: 'th_side1' } } });
  assert.deepEqual(external.auto_reply.suggestion, { count: 1, thread_id: 'th_side1' });
  assert.deepEqual(externalSuggestion(external), { threadId: 'th_side1', count: 1, label: 'Suggested reply' });
  assert.equal(externalSuggestion(parseThreadExternal({ ...binding, auto_reply: { ...auto, suggestion: { count: 3, thread_id: 'th_side1' } } })).label, '3 suggested replies');
  for (const bad of [null, 1, { count: 0, thread_id: 'th_x' }, { count: 1.5, thread_id: 'th_x' }, { count: 1000, thread_id: 'th_x' }, { count: 1, thread_id: '../x' }, { count: 1 }]) {
    const value = parseThreadExternal({ ...binding, auto_reply: { ...auto, suggestion: bad } });
    assert.equal(value.auto_reply.suggestion, undefined, JSON.stringify(bad)); assert.equal(value.auto_reply.state, 'on', 'the switch stays');
    assert.equal(externalSuggestion(value), undefined);
  }
  assert.equal(externalSuggestion(undefined), undefined); assert.equal(externalSuggestion(binding), undefined);
});
