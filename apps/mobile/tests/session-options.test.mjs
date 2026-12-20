import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The Session header has one entry; this page holds labels, link and Settings.
const state = { pushed: [], dismissed: [], copied: [], shared: [], alerts: [], app: null, focused: true };
globalThis.__sessionOptionsTest = state;
const mocks = {
  'react-native': `const s=globalThis.__sessionOptionsTest; export const Pressable='Pressable',ScrollView='ScrollView',View='View'; export const StyleSheet={create:x=>x,hairlineWidth:1}; export const Share={share:async v=>{s.shared.push(v);return {action:'sharedAction'}}}; export const Alert={alert:(...a)=>s.alerts.push(a)};`,
  'expo-router': `const s=globalThis.__sessionOptionsTest; export const useRouter=()=>({push:r=>s.pushed.push(r),navigate:r=>(s.navigated??=[]).push(r),dismissTo:r=>s.dismissed.push(r),canGoBack:()=>true,back:()=>s.dismissed.push('back')}); export const useIsFocused=()=>s.focused;`,
  'expo-symbols': `export const SymbolView='SymbolView';`,
  './FontSize': `export const Text='Text';`,
  './App': `const s=globalThis.__sessionOptionsTest; export const Notice='Notice'; export const useApp=()=>s.app; export const labelsRoute=(connection,threadId)=>({pathname:'/threads/[threadId]/labels',params:{threadId,connection}}); export const sessionFilesRoute=(connection,threadId)=>({pathname:'/threads/[threadId]/files',params:{threadId,connection}}); export const channelRoute=(connection,channelId)=>({pathname:'/channels/[channelId]',params:{channelId,connection}});`,
  './CopyToast': `const s=globalThis.__sessionOptionsTest; export const copyWithToast=async v=>{s.copied.push(v);return true};`,
  'expo-crypto': `export const randomUUID=()=>'00000000-0000-4000-8000-000000000001';`,
  './ThreadModelPicker': `export const ThreadModelPicker='ThreadModelPicker';`,
};
const bundle = await build({ entryPoints: [new URL('../src/SessionOptions.tsx', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false, external: ['react'], plugins: [{ name: 'boundary', setup(b) {
  b.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'mock' } : undefined);
  b.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path], loader: 'js' }));
} }] });
const mod = { exports: {} }; new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
const { SessionOptionsScreen } = mod.exports;

const thread = (extra = {}) => ({ id: 'th_1', title: 'Plan', project_id: 'p', markers: ['bug', 'ios'], ...extra });
const app = (threads, supportsSessionLabels = true) => ({ slot: 'second', config: { id: 'primary-id', baseUrl: 'https://agent.example' }, client: { threads: new Map(threads.map(t => [t.id, t])), supportsSessionLabels } });
const labels = root => root.root.findAll(node => node.type === 'Pressable').map(node => node.props.accessibilityLabel);
const press = async (root, label) => { const node = root.root.findAll(n => n.type === 'Pressable').find(n => n.props.accessibilityLabel === label); assert.ok(node, 'missing ' + label + ' in ' + labels(root)); await act(async () => { node.props.onPress(); await Promise.resolve(); }); };
const reset = () => Object.assign(state, { pushed: [], dismissed: [], copied: [], shared: [], alerts: [], focused: true });

test('Session options lists labels, link and Settings in that order; Labels pushes the editor page', async () => {
  reset(); state.app = app([thread()]);
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.deepEqual(labels(root), ['Edit labels, bug, ios', 'Copy session link', 'Archive session', 'Settings']);
  await press(root, 'Edit labels, bug, ios');
  assert.deepEqual(state.pushed, [{ pathname: '/threads/[threadId]/labels', params: { threadId: 'th_1', connection: 'second' } }], 'labels open as a pushed page on the same connection');
  state.pushed = [];
  await press(root, 'Copy session link');
  assert.equal(state.copied.length, 1);
  assert.match(state.copied[0], /th_1/);
  await press(root, 'Settings');
  assert.deepEqual(state.pushed, ['/settings']);
  root.unmount();
});

test('without label support the page keeps link and Settings only', async () => {
  reset(); state.app = app([thread({ markers: [] })], false);
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.deepEqual(labels(root), ['Copy session link', 'Archive session', 'Settings']);
  root.unmount();
});

test('Files appears after Labels when the server lists Session files, and opens the files page on the same connection', async () => {
  reset(); state.app = app([thread()]); state.app.client.supportsSessionFiles = true;
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.deepEqual(labels(root), ['Edit labels, bug, ios', 'Session files', 'Copy session link', 'Archive session', 'Settings']);
  await press(root, 'Session files');
  assert.deepEqual(state.pushed, [{ pathname: '/threads/[threadId]/files', params: { threadId: 'th_1', connection: 'second' } }]);
  root.unmount();
  reset(); state.app = app([thread({ markers: [] })], false); state.app.client.supportsSessionFiles = true;
  await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  const rows = root.root.findAll(n => n.props && n.props.label === 'Session files');
  assert.equal(rows[0].props.first, true, 'without labels, Files is the first row of the section');
  root.unmount();
});

test('an unavailable session shows a plain notice and no actions', async () => {
  reset(); state.app = app([thread({ archived: true })]);
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.deepEqual(labels(root), []);
  assert.equal(root.root.findByType('Notice').props.text, 'This conversation is unavailable.');
  root.unmount();
});

test('Export conversation shares the server Markdown; a failure explains itself', async () => {
  reset(); state.app = app([thread()]);
  const exported = [];
  Object.assign(state.app.client, { supportsThreadExport: true, exportThread: async id => { exported.push(id); return '# Plan\n\nhello\n'; } });
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.deepEqual(labels(root), ['Edit labels, bug, ios', 'Copy session link', 'Export conversation', 'Archive session', 'Settings']);
  await press(root, 'Export conversation');
  await act(async () => { await Promise.resolve(); });
  assert.deepEqual(exported, ['th_1']);
  assert.deepEqual(state.shared, [{ message: '# Plan\n\nhello\n', title: 'Plan' }]);
  state.app.client.exportThread = async () => { throw new Error('HTTP 503'); };
  await press(root, 'Export conversation');
  await act(async () => { await Promise.resolve(); });
  assert.equal(state.alerts.length, 1);
  assert.equal(state.alerts[0][0], 'Could not export this conversation');
  root.unmount();
});

test('Archive session confirms, archives on the server and returns to its channel', async () => {
  reset(); state.app = app([thread()]);
  const archived = [];
  state.app.client.archiveThread = async id => { archived.push(id); };
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  await press(root, 'Archive session');
  assert.equal(state.alerts.length, 1); assert.equal(state.alerts[0][0], 'Archive this session?');
  assert.deepEqual(archived, [], 'nothing happens before confirmation');
  const confirm = state.alerts[0][2].find(b => b.text === 'Archive');
  assert.equal(confirm.style, 'destructive');
  await act(async () => { confirm.onPress(); await Promise.resolve(); await Promise.resolve(); });
  assert.deepEqual(archived, ['th_1']);
  assert.deepEqual(state.dismissed, [{ pathname: '/channels/[channelId]', params: { channelId: 'p', connection: 'second' } }]);
  state.app.client.archiveThread = async () => { throw new Error('offline'); };
  state.alerts = []; state.dismissed = [];
  root.unmount();
  await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  await press(root, 'Archive session');
  await act(async () => { state.alerts[0][2].find(b => b.text === 'Archive').onPress(); await Promise.resolve(); await Promise.resolve(); });
  assert.deepEqual(state.dismissed, []);
  assert.equal(state.alerts.at(-1)[0], 'Could not archive this session');
  root.unmount();
});

const usageRows = root => root.root.findAll(node => node.type === 'View' && node.props.accessibilityRole === 'text').map(node => node.props.accessibilityLabel);

test('Usage shows the context size and the total tokens read once from the server', async () => {
  reset(); state.app = app([thread()]); const asked = [];
  Object.assign(state.app.client, { supportsThreadUsage: true, threadUsage: async id => { asked.push(id); return { contextTokens: 28202, totalTokens: 206250929, cache: { readTokens: 239459, promptTokens: 240051 } }; } });
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.deepEqual(asked, ['th_1']);
  assert.deepEqual(usageRows(root), ['Context, 28,202 tokens in the latest request', 'Cache hit, 99%: 239,459 of 240,051 input tokens of the latest turn\'s first request came from the prompt cache', 'Total, 206,250,929 tokens used by this session']);
  const values = root.root.findAll(node => node.type === 'Text').map(node => node.props.children);
  assert.ok(values.includes('Usage') && values.includes('28.2K tokens') && values.includes('99%') && values.includes('206M tokens'), String(values));
  assert.deepEqual(labels(root), ['Edit labels, bug, ios', 'Copy session link', 'Archive session', 'Settings'], 'usage rows are not buttons');
  root.unmount();
});

test('Usage hides the context without a current value, and the whole section without support or after a failed read', async () => {
  reset(); state.app = app([thread()]);
  Object.assign(state.app.client, { supportsThreadUsage: true, threadUsage: async () => ({ contextTokens: null, totalTokens: 950, cache: null }) });
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.deepEqual(usageRows(root), ['Total, 950 tokens used by this session']);
  root.unmount();
  for (const client of [{ supportsThreadUsage: false, threadUsage: async () => { throw Error('must not read'); } },
    { supportsThreadUsage: true, threadUsage: async () => { throw Error('offline'); } }]) {
    reset(); state.app = app([thread()]); Object.assign(state.app.client, client);
    await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
    assert.deepEqual(usageRows(root), []);
    assert.ok(!root.root.findAll(node => node.type === 'Text').some(node => node.props.children === 'Usage'));
    root.unmount();
  }
});

test('Switch model lists the connection models and sends native /model for this session through the outbox', async () => {
  reset(); state.app = app([thread()]);
  const enqueued = [], loads = [];
  const settings = { scope: 'connected-default', provider: 'anthropic', model: 'claude-opus-5-5', providers: [{ id: 'openai-codex', name: 'OpenAI Codex', models: ['gpt-6-luna'] }] };
  Object.assign(state.app.client, { supportsThreadModel: true, getModelSettings: async () => { loads.push(1); return settings; } });
  state.app.config.token = 't';
  state.app.outboxRef = { current: { storage: { connectionId: 'primary-id' }, enqueue: async record => { enqueued.push(record); } } };
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.deepEqual(labels(root), ['Edit labels, bug, ios', 'Copy session link', 'Switch model', 'Archive session', 'Settings']);
  const picker = () => root.root.find(node => node.type === 'ThreadModelPicker');
  assert.equal(picker().props.visible, false);
  assert.equal(loads.length, 0, 'the list loads only when the picker opens');
  await press(root, 'Switch model');
  assert.equal(picker().props.visible, true);
  assert.equal(picker().props.selected, undefined, 'no row is marked as current');
  assert.equal(picker().props.settings, settings);
  await act(async () => { picker().props.onPick({ provider: 'openai-codex', model: 'gpt-6-luna' }); await Promise.resolve(); await Promise.resolve(); });
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].threadId, 'th_1');
  assert.equal(enqueued[0].text, '/model gpt-6-luna --provider openai-codex --session');
  assert.match(enqueued[0].clientMessageId, /^mob_/);
  assert.deepEqual(state.dismissed, ['back'], 'the page returns to the session, where Hermes replies');
  assert.equal(picker().props.visible, false);
  root.unmount();
});

test('Switch model is hidden without server model support', async () => {
  reset(); state.app = app([thread()]); state.app.client.supportsThreadModel = false;
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.ok(!labels(root).includes('Switch model'));
  assert.equal(root.root.findAll(node => node.type === 'ThreadModelPicker').length, 0);
  root.unmount();
});

test('side chats: the source lists its side chats; a side chat links back to its source', async () => {
  reset();
  const source = thread({ id: 'th_1', markers: [] });
  const sides = [thread({ id: 'th_s1', title: 'Side: one', markers: [], last_message_at: 5, side_of: { thread_id: 'th_1', anchor_ref_seq: 4 } }),
    thread({ id: 'th_s2', title: 'Side: two', markers: [], running: true, last_message_at: 1, side_of: { thread_id: 'th_1', anchor_ref_seq: 6 } }),
    thread({ id: 'th_s3', title: 'Side: gone', markers: [], archived: true, side_of: { thread_id: 'th_1', anchor_ref_seq: 6 } })];
  state.app = app([source, ...sides], false);
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.deepEqual(labels(root), ['Copy session link', 'Archive session', 'Side: two, running', 'Side: one', 'Settings'], 'running first; archived side chats are hidden');
  state.navigated = [];
  await press(root, 'Side: one');
  assert.deepEqual(state.navigated, [{ pathname: '/threads/[threadId]', params: { threadId: 'th_s1' } }], 'opens the side chat as a pushed Session page');
  root.unmount();
  let side; await act(async () => { side = create(React.createElement(SessionOptionsScreen, { threadId: 'th_s1' })); });
  assert.ok(labels(side).includes('Open the source session, Plan'));
  assert.ok(!labels(side).some(label => label.startsWith('Side: ')), 'a side chat lists no side chats');
  side.unmount();
});

const LIMITS = { provider: 'anthropic', providers: [
  { id: 'openai-codex', name: 'OpenAI Codex', windows: [{ label: 'Weekly', usedPercent: 3, resetsAt: null, scope: 'account' }], accounts: [], pending: false },
  { id: 'anthropic', name: 'Anthropic', windows: [{ label: 'Current week', usedPercent: 44.9, resetsAt: Date.now() + 200 * 60_000, scope: 'account' }, { label: 'Opus', usedPercent: 10, resetsAt: null, scope: 'model' }], accounts: [], pending: false },
  { id: 'pool', name: 'Pool', windows: [], accounts: [{ label: null, state: 'limited', resetsAt: null, windows: [] }, { label: 'Work', state: 'ready', resetsAt: null, windows: [{ label: 'Weekly', usedPercent: 12, resetsAt: null, scope: 'account' }] }], pending: false },
  { id: 'custom:venice', name: 'Venice', windows: [], accounts: [], pending: false },
] };

test('Usage limits lists every provider window, the default provider first, read once when the page opens', async () => {
  reset(); state.app = app([thread()]); let asked = 0;
  Object.assign(state.app.client, { supportsProviderUsage: true, providerUsage: async () => { asked++; return LIMITS; } });
  let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
  assert.equal(asked, 1);
  const rows = usageRows(root);
  assert.match(rows[0], /^Anthropic · Current week, 44% used\. Resets in 3h( (19|20)m)?$/);
  assert.deepEqual(rows.slice(1), ['Anthropic · Opus, 10% used', 'OpenAI Codex · Weekly, 3% used', 'Pool · Account 1, Limit reached', 'Pool · Work · Weekly, 12% used', 'Venice, does not report usage limits']);
  const values = root.root.findAll(node => node.type === 'Text').map(node => node.props.children);
  assert.ok(values.includes('Usage limits') && values.includes('44%') && values.includes('Some models') && values.includes('No data'), String(values));
  assert.deepEqual(labels(root), ['Edit labels, bug, ios', 'Copy session link', 'Archive session', 'Settings'], 'limit rows are not buttons');
  root.unmount();
});

test('Usage limits hides without support, after a failed read, or when no provider reports a window', async () => {
  for (const client of [{ supportsProviderUsage: false, providerUsage: async () => { throw Error('must not read'); } },
    { supportsProviderUsage: true, providerUsage: async () => { throw Error('offline'); } },
    { supportsProviderUsage: true, providerUsage: async () => ({ provider: '', providers: [{ id: 'x', name: 'X', windows: [], accounts: [], pending: false }] }) }]) {
    reset(); state.app = app([thread()]); Object.assign(state.app.client, client);
    let root; await act(async () => { root = create(React.createElement(SessionOptionsScreen, { threadId: 'th_1' })); });
    assert.deepEqual(usageRows(root), []);
    assert.ok(!root.root.findAll(node => node.type === 'Text').some(node => node.props.children === 'Usage limits'));
    root.unmount();
  }
});
