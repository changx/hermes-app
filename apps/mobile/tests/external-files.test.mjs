import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { projectTimeline } from '../src/timeline.ts';
import { externalFileTypeLabel } from '../src/attachmentHelpers.ts';
const require = createRequire(import.meta.url);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const mocks = {
  'react-native': `export const Pressable='Pressable',View='View',ActivityIndicator='ActivityIndicator'; export const StyleSheet={create:x=>x,hairlineWidth:1};`,
  './FontSize': `export const Text='Text';`,
  'expo-symbols': `export const SymbolView='SymbolView';`,
};
const bundle = await build({ entryPoints: [new URL('../src/ExternalMessageFiles.tsx', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false, external: ['react'], plugins: [{ name: 'native-test-boundary', setup(b) {
  b.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'mock' } : undefined);
  b.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path], loader: 'js' }));
} }] });
const mod = { exports: {} }; new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
const { ExternalMessageFiles } = mod.exports;
const file = { key: '41', name: '报价单.pdf', size: 2411520, mime: 'application/pdf', command: '/tg-file 41', state: 'remote' };
const attachment = { id: 'att_report', thread_id: 't', name: file.name, mime: file.mime, size: file.size, state: 'available' };
const renderAttachment = item => React.createElement('NativeAttachment', { id: item.id });
const element = (items, props = {}) => React.createElement(ExternalMessageFiles, { items, onFetch: async () => undefined, renderAttachment, ...props });
const action = (root, key = '41') => root.root.findAllByProps({ testID: `external-file-action-${key}` })[0];
const text = root => root.root.findAllByType('Text').map(t => t.props.children).join('|');

test('files: cards show type, name, size, Download, Downloading spinner, failed Retry and Too large', async () => {
  let root; await act(async () => { root = create(element([file])); });
  try {
    assert.match(text(root), /PDF.*报价单.pdf.*2.3 MB.*Download/);
    assert.equal(action(root).props.accessibilityLabel, 'Download: 报价单.pdf');
    await act(async () => root.update(element([{ ...file, state: 'fetching' }])));
    assert.equal(action(root), undefined); assert.match(text(root), /Downloading…/);
    assert.equal(root.root.findAllByType('ActivityIndicator').length, 1);
    await act(async () => root.update(element([{ ...file, state: 'failed', error: 'File expired' }])));
    assert.equal(action(root).props.children.props.children, 'Retry'); assert.match(text(root), /File expired/);
    await act(async () => root.update(element([{ ...file, command: undefined }])));
    assert.equal(action(root), undefined); assert.match(text(root), /Too large for the App/);
    await act(async () => root.update(element([file], { disabled: true })));
    assert.equal(action(root).props.disabled, true);
  } finally { await act(async () => root.unmount()); }
});

test('files: one press submits once, Downloading is immediate and lasts until the server state changes', async () => {
  const commands = []; let resolve;
  const onFetch = command => { commands.push(command); return new Promise(yes => { resolve = yes; }); };
  let root; await act(async () => { root = create(element([file], { onFetch })); });
  try {
    const press = action(root).props.onPress;
    await act(async () => { press(); press(); });
    assert.deepEqual(commands, ['/tg-file 41']); assert.equal(action(root), undefined); assert.match(text(root), /Downloading…/);
    await act(async () => resolve());
    assert.equal(action(root), undefined, 'a successful receipt alone does not change the card');
    await act(async () => root.update(element([{ ...file }], { onFetch })));
    assert.match(text(root), /Downloading…/, 'a harmless re-read must not enable a second download');
    await act(async () => root.update(element([{ ...file, state: 'failed', error: 'Download timed out' }], { onFetch })));
    assert.equal(action(root).props.children.props.children, 'Retry'); assert.match(text(root), /Download timed out/);
    await act(async () => action(root).props.onPress());
    assert.deepEqual(commands, ['/tg-file 41', '/tg-file 41']);
    await act(async () => root.update(element([{ ...file, state: 'attached', attachment_id: attachment.id }], { attachments: [attachment], onFetch })));
    await act(async () => resolve('late failure'));
    assert.equal(root.root.findAllByType('NativeAttachment').length, 1); assert.equal(root.root.findAllByProps({ testID: 'external-file-41' }).length, 0);
  } finally { await act(async () => root.unmount()); }
});

test('files: receipt/transport failure restores Retry with its reason and offline presses do not send', async () => {
  const commands = []; let reject;
  const onFetch = command => { commands.push(command); return new Promise((_yes, no) => { reject = no; }); };
  let root; await act(async () => { root = create(element([file], { onFetch, disabled: true })); });
  try {
    await act(async () => action(root).props.onPress()); assert.deepEqual(commands, []);
    await act(async () => root.update(element([file], { onFetch })));
    await act(async () => action(root).props.onPress());
    await act(async () => reject(new Error('private transport diagnostic')));
    assert.equal(action(root).props.children.props.children, 'Retry');
    assert.match(text(root), /The file could not be downloaded. Try again./); assert.doesNotMatch(text(root), /private transport/);
    await act(async () => root.update(element([file], { onFetch: async () => 'File expired' })));
    await act(async () => action(root).props.onPress());
    assert.match(text(root), /File expired/); assert.equal(action(root).props.disabled, false);
  } finally { await act(async () => root.unmount()); }
});

test('files: each card acts independently and attached references display the ordinary attachment once in file order', async () => {
  const commands = [], second = { ...file, key: '42', name: 'clip.mp4', command: '/tg-file 42', mime: 'video/mp4' };
  let root; await act(async () => { root = create(element([file, second], { onFetch: async command => { commands.push(command); } })); });
  try {
    await act(async () => action(root).props.onPress());
    assert.equal(action(root), undefined); assert.equal(action(root, '42').props.disabled, false);
    await act(async () => action(root, '42').props.onPress()); assert.deepEqual(commands, ['/tg-file 41', '/tg-file 42']);
    const photo = { ...attachment, id: 'att_photo', name: 'photo.jpg' };
    await act(async () => root.update(element([{ ...file, state: 'attached', attachment_id: attachment.id }, second], { attachments: [photo, attachment] })));
    assert.deepEqual(root.root.findAllByType('NativeAttachment').map(a => a.props.id), [attachment.id, photo.id]);
    assert.equal(action(root, '42'), undefined, 'another file changing must not reset the second card');
    await act(async () => root.update(element(undefined, { attachments: [photo, attachment] })));
    assert.deepEqual(root.root.findAllByType('NativeAttachment').map(a => a.props.id), [photo.id, attachment.id], 'old messages without files keep all attachments');
  } finally { await act(async () => root.unmount()); }
});

test('files: timeline projection preserves metadata and memo comparison notices state-only updates', () => {
  const message = { id: 'm', ref_seq: 1, role: 'assistant', text: '#41 ← James: file', files: [file] };
  assert.equal(projectTimeline([message], null, 't')[0].files, message.files);
  assert.equal(externalFileTypeLabel(file), 'PDF'); assert.equal(externalFileTypeLabel({ name: 'clip', mime: 'video/mp4' }), 'VIDEO');
  const src = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
  assert.match(src('ChatTimeline.tsx'), /prev\.row\.files === next\.row\.files/);
  assert.match(src('App.tsx'), /bridged && row\.files\?\.length/);
  assert.match(src('App.tsx'), /const external = sideSource \? undefined : /, 'side chats and normal sessions use the unchanged attachment path');
  assert.match(src('App.tsx'), /client\.fetchExternalFile\(threadId, command, 'file_' \+ Crypto\.randomUUID\(\)\)/);
});
