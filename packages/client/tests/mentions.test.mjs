import test from 'node:test';
import assert from 'node:assert/strict';
import { HermesClient, EXTERNAL_MEMBERS_TTL_MS, parseExternalMembers, mentionTrigger, filterMentionMembers, replaceMention } from '../dist/index.js';

const james = { id: '123', name: 'James Bond', username: 'atualu', insert: '@atualu' };
const mei = { id: '456', name: '小梅', username: null, insert: '@小梅' };
const binding = { source: 'telegram', account: 'jacob', chat_id: '-123', chat_kind: 'group' };
const thread = (id, extra = {}) => ({ id, project_id: 'p', title: 'TG · Team', archived: false, external: binding, ...extra });

test('mentions: trigger requires a collapsed caret at a boundary; names can contain spaces, never line breaks', () => {
  for (const [text, query] of [['@', ''], ['Hi @Ja', 'Ja'], ['#41 @James B', 'James B'], ['hello\n@小', '小'], ['x\t@at', 'at']]) {
    assert.deepEqual(mentionTrigger(text, text.length), { start: text.lastIndexOf('@'), end: text.length, query });
  }
  for (const text of ['james@example', 'Hi(@Ja', 'Hi@@Ja', '@James\n', '@James\r', '@James\u2028']) assert.equal(mentionTrigger(text, text.length), undefined, text);
  assert.equal(mentionTrigger('@Ja', 3, 1), undefined);
  for (const caret of [-1, 9, 1.5, NaN]) assert.equal(mentionTrigger('@Ja', caret), undefined);
  assert.deepEqual(mentionTrigger('hey @Ja suffix', 7), { start: 4, end: 7, query: 'Ja' });
});

test('mentions: prefix then contains, case-insensitive name/username, stable server order, eight rows', () => {
  const members = [{ ...james, id: '1', name: 'Sir James', username: 'other' }, james, mei, { ...james, id: '4', name: 'Janet', username: 'superJames' }];
  assert.deepEqual(filterMentionMembers(members, ''), members);
  assert.deepEqual(filterMentionMembers(members, 'JAM'), [james, members[0], members[3]]);
  assert.deepEqual(filterMentionMembers(members, 'ATU'), [james]);
  assert.deepEqual(filterMentionMembers(members, '小'), [mei]);
  assert.deepEqual(filterMentionMembers(members, 'James B'), [james]);
  assert.deepEqual(filterMentionMembers(members, 'James nope'), []);
  const many = Array.from({ length: 20 }, (_, i) => ({ ...james, id: String(i) }));
  assert.deepEqual(filterMentionMembers(many, ''), many.slice(0, 8));
});

test('mentions: replacement uses server insert verbatim plus one space and preserves UTF-16 prefix/suffix', () => {
  const text = '😀 #41 @James B suffix', caret = text.indexOf(' suffix'), trigger = mentionTrigger(text, caret);
  assert.deepEqual(replaceMention(text, trigger, james), { text: '😀 #41 @atualu  suffix', caret: '😀 #41 @atualu '.length });
  for (const member of [mei, { ...mei, insert: '@456' }, { ...mei, name: 'James Bond', insert: '@James Bond' }]) {
    assert.deepEqual(replaceMention('@Ja', mentionTrigger('@Ja', 3), member), { text: member.insert + ' ', caret: member.insert.length + 1 });
  }
  assert.equal(replaceMention('newer draft', trigger, james), undefined);
  assert.equal(replaceMention('@Jo', mentionTrigger('@Ja', 3), james), undefined);
});

test('members response: nullable/fractional timestamp, invalid and duplicate rows drop individually without reordering', () => {
  assert.deepEqual(parseExternalMembers({ members: [james, null, {}, { ...james, name: 'duplicate' }, mei], updated_at: 1796108203.5 }), { members: [james, mei], updated_at: 1796108203.5 });
  for (const invalid of [{ ...james, id: 123 }, { ...james, name: '' }, { ...james, name: 'a\nb' }, { ...james, username: '@bad' }, { ...james, insert: '' }, { ...james, insert: '@bad\n' }]) {
    assert.deepEqual(parseExternalMembers({ members: [invalid, mei] }).members, [mei]);
  }
  for (const value of [undefined, null, [], { members: [], updated_at: null }, { updated_at: -1 }, { updated_at: Infinity }]) assert.deepEqual(parseExternalMembers(value), { members: [], updated_at: null });
});

test('members API: capability and main group binding gate every request, token/path/order and five-minute per-Thread cache', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const calls = [];
  let cap = false, fail = false;
  const sdk = new HermesClient({ token: () => 'paired-fixture', socket: {}, http: { request: async (method, path, token, body) => {
    calls.push([method, path, token, body]);
    if (path === '/v1/capabilities') return { status: 200, body: { protocol: 1, thread_external_members: cap } };
    return { status: fail ? 503 : 200, body: { members: [mei, james], updated_at: 1796108203 } };
  } } });
  sdk.threads.set('t', thread('t'));
  await sdk.capabilities();
  assert.equal(sdk.supportsExternalMembers, false);
  assert.deepEqual((await sdk.externalMembers('t')).members, []);
  cap = true; await sdk.capabilities();
  for (const [id, extra] of [['normal', { external: undefined }], ['dm', { external: { ...binding, chat_kind: 'dm' } }], ['side', { side_of: { thread_id: 't', anchor_ref_seq: 1 } }], ['archived', { archived: true }]]) {
    sdk.threads.set(id, thread(id, extra)); assert.deepEqual((await sdk.externalMembers(id)).members, []);
  }
  assert.deepEqual((await sdk.externalMembers('missing')).members, []);
  assert.equal(calls.length, 2);
  const first = await sdk.externalMembers('t');
  assert.deepEqual(first.members, [mei, james]);
  assert.deepEqual(calls.at(-1), ['GET', '/v1/threads/t/external-members', 'paired-fixture', undefined]);
  t.mock.timers.tick(EXTERNAL_MEMBERS_TTL_MS - 1);
  assert.equal(await sdk.externalMembers('t'), first);
  assert.equal(calls.length, 3);
  sdk.threads.set('other', thread('other'));
  await sdk.externalMembers('other'); assert.equal(calls.length, 4);
  t.mock.timers.tick(1);
  fail = true; await assert.rejects(sdk.externalMembers('t'), /HTTP 503/);
  fail = false; await sdk.externalMembers('t'); assert.equal(calls.length, 6, 'a failed refresh never leaves old cached members');
  sdk.threads.set('t', thread('t', { external: { ...binding, chat_id: '-456' } }));
  await sdk.externalMembers('t'); assert.equal(calls.length, 7, 'a new binding does not reuse another chat\'s members');
  cap = false; await sdk.capabilities();
  assert.deepEqual((await sdk.externalMembers('t')).members, []);
});

test('members API: concurrent requests share work; an empty list is cached; clients never share credentials or members', async () => {
  let finish, count = 0;
  const response = new Promise(resolve => { finish = resolve; });
  const sdk = new HermesClient({ token: () => 'a', socket: {}, http: { request: async () => { count++; return response; } } });
  sdk.supportsExternalMembers = true; sdk.threads.set('t', thread('t'));
  const a = sdk.externalMembers('t'), b = sdk.externalMembers('t');
  finish({ status: 200, body: { members: [], updated_at: null } });
  assert.deepEqual(await a, await b); assert.equal(count, 1);
  assert.deepEqual((await sdk.externalMembers('t')).members, []); assert.equal(count, 1);
  const other = new HermesClient({ token: () => 'b', socket: {}, http: { request: async () => { count++; return { status: 200, body: { members: [james], updated_at: 2 } }; } } });
  other.supportsExternalMembers = true; other.threads.set('t', thread('t'));
  assert.deepEqual((await other.externalMembers('t')).members, [james]); assert.equal(count, 2);
});
