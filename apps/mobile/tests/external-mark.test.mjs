import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// The plane of a bridged session and its auto-reply badge (docs/external-chat.md); the native boundary is replaced.
const mocks = {
  'react-native': `export const View='View'; export const StyleSheet={create:x=>x,hairlineWidth:1};`,
  'expo-symbols': `export const SymbolView='SymbolView';`,
};
const bundle = await build({ entryPoints: [new URL('../src/ExternalMark.tsx', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false, external: ['react'], plugins: [{ name: 'native-test-boundary', setup(b) {
  b.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'mock' } : undefined);
  b.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path], loader: 'js' }));
} }] });
const mod = { exports: {} }; new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
const { ExternalMark } = mod.exports;
const auto = (state, extra = {}) => ({ state, on_command: '/tg-reply on', off_command: '/tg-reply off', ...extra });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const flat = style => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
const badge = root => { const found = root.root.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('external-mark-auto-'));
  return found.length ? { mode: found[0].props.testID.replace('external-mark-auto-', ''), style: flat(found[0].props.style) } : null; };

test('the plane alone when the bridge reports no state; a badge for on, off and paused', async () => {
  let root; await act(async () => { root = create(React.createElement(ExternalMark, {})); });
  try {
    assert.equal(badge(root), null);
    assert.equal(root.root.findAllByType('SymbolView').length, 1);
    await act(async () => root.update(React.createElement(ExternalMark, { auto: auto('on') })));
    assert.deepEqual([badge(root).mode, badge(root).style.backgroundColor], ['on', '#238636']);
    await act(async () => root.update(React.createElement(ExternalMark, { auto: auto('off') })));
    assert.deepEqual([badge(root).mode, badge(root).style.backgroundColor, badge(root).style.borderColor], ['off', '#ffffff', '#8a94a3']);
    await act(async () => root.update(React.createElement(ExternalMark, { auto: auto('on', { paused_until: Date.now() / 1000 + 1500 }) })));
    assert.deepEqual([badge(root).mode, badge(root).style.backgroundColor], ['paused', '#b7791f']);
    const s = badge(root).style;
    assert.deepEqual([s.position, s.width, s.height], ['absolute', 7, 7], 'the badge lies on the plane and does not widen the row');
    assert.equal(root.root.findAllByType('SymbolView').length, 1, 'the plane stays');
  } finally { await act(async () => root.unmount()); }
});

test('a pause that ends while the list is shown changes the badge without a new row', async () => {
  let root; await act(async () => { root = create(React.createElement(ExternalMark, { auto: auto('on', { paused_until: Date.now() / 1000 + 0.3 }) })); });
  try {
    assert.equal(badge(root).mode, 'paused');
    await act(async () => { await sleep(700); });
    assert.equal(badge(root).mode, 'on');
  } finally { await act(async () => root.unmount()); }
});
