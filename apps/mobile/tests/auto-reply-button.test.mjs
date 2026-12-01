import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// The auto-reply switch of a bridged session (docs/external-chat.md); the native boundary is replaced.
const mocks = {
  'react-native': `export const Pressable='Pressable',View='View'; export const StyleSheet={create:x=>x,hairlineWidth:1};`,
  './FontSize': `export const Text='Text';`,
};
const bundle = await build({ entryPoints: [new URL('../src/AutoReplyButton.tsx', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false, external: ['react'], plugins: [{ name: 'native-test-boundary', setup(b) {
  b.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'mock' } : undefined);
  b.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path], loader: 'js' }));
} }] });
const mod = { exports: {} }; new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
const { AutoReplyButton } = mod.exports;
const auto = (state, extra = {}) => ({ state, on_command: '/tg-reply on', off_command: '/tg-reply off', ...extra });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = root => { const b = root.root.findByProps({ testID: 'auto-reply-button' }); const text = b.findByType('Text');
  return { label: b.props.accessibilityLabel, hint: b.props.accessibilityHint, state: b.props.accessibilityState, disabled: b.props.disabled, text: text.props.children, press: b.props.onPress, role: b.props.accessibilityRole }; };

test('the switch shows on, off and paused, and says what a press does', async () => {
  let root; const el = (value, props = {}) => React.createElement(AutoReplyButton, { auto: value, onSwitch: async () => {}, ...props });
  await act(async () => { root = create(el(auto('on'))); });
  try {
    assert.deepEqual({ ...read(root), press: undefined }, { label: 'Auto-reply on', hint: 'Tap to turn auto-reply off.', state: { checked: true, disabled: false, busy: false }, disabled: false, text: 'Auto-reply on', press: undefined, role: 'switch' });
    await act(async () => root.update(el(auto('off'))));
    assert.deepEqual([read(root).label, read(root).hint, read(root).state.checked], ['Auto-reply off', 'Tap to turn auto-reply on.', false]);
    await act(async () => root.update(el(auto('on', { paused_until: Date.now() / 1000 + 1500 }))));
    const paused = read(root);
    assert.match(paused.label, /^Auto-reply paused until \d\d:\d\d$/); assert.equal(paused.text, 'Auto-reply paused');
    assert.equal(paused.hint, 'Tap to resume auto-reply now.'); assert.equal(paused.state.checked, 'mixed');
    // Offline: shown, not usable.
    await act(async () => root.update(el(auto('on'), { disabled: true })));
    assert.equal(read(root).disabled, true); assert.equal(read(root).state.disabled, true);
  } finally { await act(async () => root.unmount()); }
});

test('a press asks once, waits for the new state on the row, and a failure frees the button', async () => {
  const asked = []; let settle;
  const onSwitch = on => { asked.push(on); return new Promise((resolve, reject) => { settle = ok => ok ? resolve() : reject(new Error('no')); }); };
  let root; const el = value => React.createElement(AutoReplyButton, { auto: value, onSwitch });
  await act(async () => { root = create(el(auto('on'))); });
  try {
    await act(async () => read(root).press());
    assert.deepEqual(asked, [false]);
    assert.equal(read(root).disabled, true); assert.equal(read(root).state.busy, true);
    assert.equal(read(root).label, 'Auto-reply on', 'the state shown is the bridge\'s, never a guess');
    await act(async () => read(root).press());
    assert.deepEqual(asked, [false], 'a second press while waiting asks nothing');
    await act(async () => { settle(true); await sleep(5); });
    assert.equal(read(root).disabled, true, 'the button waits for the new state after the request returns');
    await act(async () => root.update(el(auto('off'))));
    assert.equal(read(root).disabled, false); assert.equal(read(root).label, 'Auto-reply off');
    // Off: a press asks for on. A failure frees the button and the state stays.
    await act(async () => read(root).press());
    assert.deepEqual(asked, [false, true]);
    await act(async () => { settle(false); await sleep(20); });
    assert.equal(read(root).disabled, false); assert.equal(read(root).label, 'Auto-reply off');
    // Paused: a press resumes.
    await act(async () => root.update(el(auto('on', { paused_until: Date.now() / 1000 + 1500 }))));
    await act(async () => read(root).press());
    assert.deepEqual(asked, [false, true, true]);
  } finally { await act(async () => root.unmount()); }
});

test('a pause that ends while the session is open shows as on without a new row', async () => {
  let root;
  await act(async () => { root = create(React.createElement(AutoReplyButton, { auto: auto('on', { paused_until: Date.now() / 1000 + 0.3 }), onSwitch: async () => {} })); });
  try {
    assert.equal(read(root).text, 'Auto-reply paused');
    await act(async () => { await sleep(700); });
    assert.equal(read(root).text, 'Auto-reply on');
  } finally { await act(async () => root.unmount()); }
});

test('the session page passes the switch only for a bridged main session', () => {
  const src = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
  assert.match(src('App.tsx'), /const autoState = external\?\.auto_reply;/, 'a side chat has no binding, so no switch');
  assert.match(src('App.tsx'), /switchAutoReply\(id, on, 'sw_' \+ Crypto\.randomUUID\(\)\)/);
  assert.match(src('ChatTimeline.tsx'), /\{!!props\.autoReply && !!props\.onAutoReply && <AutoReplyButton /);
  assert.match(src('ChatTimeline.tsx'), /\{!!props\.composerTarget && <View style=\{styles\.targetRow\}>/, 'the switch is inside the target row');
});
