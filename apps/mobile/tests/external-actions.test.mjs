import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { createRequire } from 'node:module';
import { projectTimeline } from '../src/timeline.ts';
const require = createRequire(import.meta.url);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Assist mode (tg-userbot docs/design.md §10.12): the buttons of a suggested-reply card, and the entry in the main Session.
const mocks = {
  'react-native': `export const Pressable='Pressable',View='View',ActivityIndicator='ActivityIndicator'; export const StyleSheet={create:x=>x,hairlineWidth:1};`,
  './FontSize': `export const Text='Text';`,
};
const load = async file => {
  const bundle = await build({ entryPoints: [new URL(`../src/${file}`, import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false, external: ['react'], plugins: [{ name: 'native-test-boundary', setup(b) {
    b.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'mock' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path], loader: 'js' }));
  } }] });
  const mod = { exports: {} }; new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
};
const { ExternalMessageActions } = await load('ExternalMessageActions.tsx');
const { SuggestionButton } = await load('SuggestionButton.tsx');
const send = { key: 'send', label: 'Send to Telegram', command: '/tg-draft send 7', style: 'primary', state: 'ready' };
const drop = { key: 'drop', label: 'Dismiss', command: '/tg-draft drop 7', style: 'default', state: 'ready' };
const element = (actions, props = {}) => React.createElement(ExternalMessageActions, { actions, onRun: async () => undefined, ...props });
const button = (root, key) => root.root.findAllByProps({ testID: `external-action-button-${key}` })[0];
const text = root => root.root.findAllByType('Text').map(t => t.props.children).join('|');

test('actions: ready buttons, running spinner, done note, failed note with the button, hidden nothing', async () => {
  let root; await act(async () => { root = create(element([send, drop])); });
  try {
    assert.equal(text(root), 'Send to Telegram|Dismiss');
    assert.equal(button(root, 'send').props.accessibilityState.disabled, false);
    await act(async () => root.update(element([{ ...send, state: 'running' }, { ...drop, state: 'hidden' }])));
    assert.equal(button(root, 'send').props.accessibilityState.busy, true); assert.equal(button(root, 'drop'), undefined);
    assert.equal(root.root.findAllByType('ActivityIndicator').length, 1);
    await act(async () => root.update(element([{ ...send, state: 'done', note: '已发送 #45' }, { ...drop, state: 'hidden' }])));
    assert.equal(button(root, 'send'), undefined); assert.equal(text(root), '已发送 #45');
    await act(async () => root.update(element([{ ...send, state: 'failed', note: '发送失败：FloodWait' }, drop])));
    assert.equal(button(root, 'send').props.disabled, false); assert.match(text(root), /发送失败：FloodWait/);
    assert.equal(root.root.findAll(n => n.props.accessibilityRole === 'alert').length > 0, true);
    await act(async () => root.update(element([{ ...send, state: 'hidden', note: '已过时：有了新的建议' }, { ...drop, state: 'hidden' }])));
    assert.equal(text(root), '已过时：有了新的建议'); assert.equal(button(root, 'send'), undefined);
    await act(async () => root.update(element([send, drop], { disabled: true })));
    assert.equal(button(root, 'send').props.disabled, true);
    await act(async () => root.update(element(undefined)));
    assert.equal(root.toJSON(), null);
  } finally { await act(async () => root.unmount()); }
});

test('actions: one press per message; the wait lasts until the server state changes; a refusal shows and allows a retry', async () => {
  const commands = []; let resolve;
  const onRun = command => { commands.push(command); return new Promise(yes => { resolve = yes; }); };
  let root; await act(async () => { root = create(element([send, drop], { onRun })); });
  try {
    const sendPress = button(root, 'send').props.onPress, dropPress = button(root, 'drop').props.onPress;
    await act(async () => { sendPress(); sendPress(); dropPress(); });
    assert.deepEqual(commands, ['/tg-draft send 7'], 'a double tap and the other button run nothing more');
    assert.equal(button(root, 'send').props.accessibilityState.busy, true); assert.equal(button(root, 'drop').props.disabled, true);
    await act(async () => resolve());
    assert.equal(button(root, 'send').props.accessibilityState.busy, true, 'a successful receipt alone does not end the wait');
    await act(async () => root.update(element([{ ...send }, drop], { onRun })));
    assert.equal(button(root, 'send').props.accessibilityState.busy, true, 'a harmless re-read keeps the wait');
    await act(async () => root.update(element([{ ...send, state: 'done', note: '已发送 #45' }, { ...drop, state: 'hidden' }], { onRun })));
    assert.equal(text(root), '已发送 #45');
    // A refusal from the bridge: its text shows, the buttons work again.
    const refusing = async () => '建议 #8 已过时';
    await act(async () => root.update(element([{ ...send, command: '/tg-draft send 8' }, { ...drop, command: '/tg-draft drop 8' }], { onRun: refusing })));
    await act(async () => { button(root, 'send').props.onPress(); });
    assert.match(text(root), /建议 #8 已过时/); assert.equal(button(root, 'send').props.disabled, false); assert.equal(button(root, 'drop').props.disabled, false);
    const failing = async () => { throw new Error('socket'); };
    await act(async () => root.update(element([{ ...send, command: '/tg-draft send 9' }, drop], { onRun: failing })));
    await act(async () => { button(root, 'send').props.onPress(); });
    assert.match(text(root), /That did not work\. Try again\./);
  } finally { await act(async () => root.unmount()); }
});

test('suggestion entry: label and press; the timeline keeps message actions', async () => {
  const opened = [];
  let root; await act(async () => { root = create(React.createElement(SuggestionButton, { label: '2 suggested replies', onOpen: () => opened.push('s') })); });
  try {
    const entry = root.root.findByProps({ testID: 'suggestion-button' });
    assert.equal(entry.props.accessibilityLabel, '2 suggested replies'); assert.equal(entry.props.accessibilityRole, 'button');
    assert.match(text(root), /2 suggested replies/);
    await act(async () => entry.props.onPress());
    assert.deepEqual(opened, ['s']);
  } finally { await act(async () => root.unmount()); }
  const rows = projectTimeline([{ id: 'm', ref_seq: 9, role: 'assistant', display_kind: 'final', text: '📝 建议回复 #7\n好的', attachments: [], actions: [send, drop] }], null, 's');
  assert.deepEqual(rows.find(row => row.refSeq === 9)?.actions, [send, drop]);
});
