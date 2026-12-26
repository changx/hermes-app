import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import test, { mock } from 'node:test';
const require = createRequire(import.meta.url);

// Floating sidebar (docs/desktop-sidebar-float.md): main-process view, edge watcher and wiring.
const compiled = await build({ stdin: { resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts', contents: `
  export * from './src/main/sidebar-float';
  export { addPageView } from './src/main/view-stack';
  export { DesktopTabManager } from './src/main/tab-manager';
  export { watchSidebarEdge, EDGE_WIDTH } from './src/renderer/sidebar-edge';
` }, bundle: true, format: 'cjs', platform: 'node', external: ['electron'], write: false });
let counter = 0;
class Contents extends EventEmitter {
  id = ++counter; sent = []; destroyed = false; focused = false; loading = false;
  loadFile(file) { this.file = file; return Promise.resolve(); } getURL() { return 'file:///app/index.html'; } send(name, value) { this.sent.push([name, value]); }
  isDestroyed() { return this.destroyed; } close() { this.destroyed = true; } setAudioMuted() {} focus() { this.focused = true; } isFocused() { return this.focused; }
  isCrashed() { return false; } isLoading() { return this.loading; }
}
class View { webContents = new Contents(); constructor(options) { this.options = options; } setVisible(v) { this.visible = v; } setBounds(v) { this.bounds = v; } setBackgroundColor(v) { this.background = v; } }
const mod = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(name => name === 'electron' ? { WebContentsView: View } : require(name), mod, mod.exports);
const { SidebarFloat, pointerOverFloat, pointerAtEdge, sidebarFloatState, sidebarCommand, FLOAT_SHADOW, FLOAT_POLL_MS, FLOAT_LEAVE_TICKS, EDGE_INSIDE, EDGE_OUTSIDE, EDGE_DWELL_MS, EDGE_POLL_MS, EDGE_SETTLE_MS, DesktopTabManager, watchSidebarEdge, EDGE_WIDTH, addPageView } = mod.exports;

function windowFixture() {
  const children = [];
  return { children, webContents: new Contents(), contentView: { children, addChildView(v, i) { const at = children.indexOf(v); if (at >= 0) children.splice(at, 1); if (i === undefined) children.push(v); else children.splice(i, 0, v); }, removeChildView(v) { const at = children.indexOf(v); if (at >= 0) children.splice(at, 1); } },
    title: 'Hermes', getTitle() { return this.title; }, setTitle(value) { this.title = value; }, isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, getContentSize: () => [1200, 800], getContentBounds: () => ({ x: 100, y: 50, width: 1200, height: 800 }) };
}
/** Advances mocked time one pointer check at a time (one large tick reports its end time to every callback). */
function step(ms) { for (let t = 0; t < ms; t += EDGE_POLL_MS) mock.timers.tick(EDGE_POLL_MS); }
function floatFixture() {
  const window = windowFixture(), events = { focus: 0, hidden: 0 }, pointer = { x: 110, y: 300 };
  const float = new SidebarFloat({ window, directory: '/app/main', secure() {}, shortcuts() {}, snapshot: () => ({ revision: 7, channels: [], threads: [] }),
    pointer: () => pointer, restoreFocus: () => events.focus++, hidden: () => events.hidden++ });
  return { float, window, events, pointer };
}

test('a page view added while the sidebar floats goes below it; without the float it goes on top', () => {
  const f = floatFixture(), first = new View(), second = new View();
  addPageView(f.window, first); assert.deepEqual(f.window.children, [first], 'no float: on top');
  f.float.configure({ enabled: true, width: 280 });
  const view = f.window.children.at(-1);
  mock.timers.enable({ apis: ['setInterval', 'Date'] });
  try {
    f.float.edge(); step(EDGE_DWELL_MS); assert.equal(f.float.visible, true);
    // A new tab or browser pane opens while the sidebar floats.
    addPageView(f.window, second);
    assert.deepEqual(f.window.children, [first, second, view], 'the new page is below the floating sidebar');
  } finally { f.float.dispose(); mock.timers.reset(); }
});

test('the float covers the sidebar width, inside the window content', () => {
  const content = { x: 100, y: 50, width: 1200, height: 800 };
  assert.equal(pointerOverFloat({ x: 100, y: 60 }, content, 280), true);
  assert.equal(pointerOverFloat({ x: 100 - EDGE_OUTSIDE, y: 60 }, content, 280), true, 'the edge zone past the window side keeps it');
  assert.equal(pointerOverFloat({ x: 99 - EDGE_OUTSIDE, y: 60 }, content, 280), false);
  assert.equal(pointerOverFloat({ x: 379, y: 60 }, content, 280), true);
  assert.equal(pointerOverFloat({ x: 380, y: 60 }, content, 280), false, 'right of the sidebar (the shadow strip counts as outside)');
  assert.equal(pointerOverFloat({ x: 150, y: 40 }, content, 280), false, 'above the window content');
  assert.equal(pointerOverFloat({ x: 150, y: 850 }, content, 280), false, 'below the window content');
});

test('float requests are validated: the state has a bounded width; commands carry only a kind and one ID', () => {
  assert.deepEqual(sidebarFloatState({ enabled: true, width: 280.4 }), { enabled: true, width: 280 });
  assert.deepEqual(sidebarFloatState({ enabled: false, width: 99999 }), { enabled: false, width: 1200 });
  assert.throws(() => sidebarFloatState({ enabled: 'yes', width: 280 }), /Invalid/);
  assert.throws(() => sidebarFloatState({ enabled: true, width: Number.NaN }), /Invalid/);
  assert.deepEqual(sidebarCommand({ kind: 'pin', extra: 1 }), { kind: 'pin' });
  assert.deepEqual(sidebarCommand({ kind: 'rename', threadId: 'th_1' }), { kind: 'rename', threadId: 'th_1' });
  assert.deepEqual(sidebarCommand({ kind: 'project', channelId: 'p' }), { kind: 'project', channelId: 'p' });
  assert.throws(() => sidebarCommand({ kind: 'labels' }), /Invalid/);
  assert.throws(() => sidebarCommand({ kind: 'archive', threadId: 'th_1' }), /Invalid/);
  assert.throws(() => sidebarCommand({ kind: 'rename', threadId: 'x'.repeat(201) }), /Invalid/);
});

test('collapsed: the page loads hidden ahead of time; the edge shows it above the Session pages with the newest snapshot', () => {
  const f = floatFixture(), session = new View();
  f.float.edge(); assert.equal(f.window.children.length, 0, 'off while the sidebar is shown');
  f.float.configure({ enabled: true, width: 280 });
  const view = f.window.children[0];
  assert.deepEqual(view.options.webPreferences.additionalArguments, ['--hermes-sidebar-view']);
  assert.equal(view.options.webPreferences.sandbox, true); assert.equal(view.options.webPreferences.contextIsolation, true);
  assert.equal(view.background, '#00000000'); assert.equal(view.visible, false); assert.match(view.webContents.file, /renderer\/index\.html$/);
  f.window.contentView.addChildView(session);
  f.float.publish({ revision: 1 }); assert.equal(view.webContents.sent.length, 0, 'no snapshots while hidden');
  mock.timers.enable({ apis: ['setInterval', 'Date'] });
  try {
    f.float.edge(); assert.equal(f.float.visible, false, 'not before the pointer stays at the edge');
    step(EDGE_DWELL_MS);
    assert.equal(f.window.children.at(-1), view, 'above the Session page');
    assert.equal(view.visible, true); assert.deepEqual(view.bounds, { x: 0, y: 0, width: 280 + FLOAT_SHADOW, height: 800 });
    assert.deepEqual(view.webContents.sent[0], ['desktop:snapshot', { revision: 7, channels: [], threads: [] }], 'a full snapshot before it shows');
    f.float.publish({ revision: 8, channels: [], threads: [] });
    assert.equal(view.webContents.sent[1][1].kind, 'delta');
    // The pointer stays over the sidebar: it stays.
    mock.timers.tick(FLOAT_POLL_MS * 10); assert.equal(f.float.visible, true);
    // The pointer leaves: it hides after a few checks, and the hover card closes with it.
    f.pointer.x = 500; mock.timers.tick(FLOAT_POLL_MS * (FLOAT_LEAVE_TICKS - 1)); assert.equal(f.float.visible, true);
    mock.timers.tick(FLOAT_POLL_MS); assert.equal(f.float.visible, false); assert.equal(view.visible, false); assert.equal(f.events.hidden, 1);
    assert.equal(f.events.focus, 0, 'the Session page kept the keyboard');
  } finally { mock.timers.reset(); }
});

test('an open menu of the floating sidebar keeps it; a focused float gives the keyboard back when it hides', () => {
  const f = floatFixture(); f.float.configure({ enabled: true, width: 300 });
  mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const show = () => { f.pointer.x = 105; f.float.edge(); step(EDGE_DWELL_MS); assert.equal(f.float.visible, true); };
  try {
    show(); const release = f.float.holdForMenu();
    f.pointer.x = 900; mock.timers.tick(FLOAT_POLL_MS * 10); f.float.blur();
    assert.equal(f.float.visible, true, 'the menu is outside the sidebar, but it belongs to it');
    release(); release();
    f.window.children[0].webContents.focused = true;
    mock.timers.tick(FLOAT_POLL_MS * FLOAT_LEAVE_TICKS); assert.equal(f.float.visible, false);
    assert.equal(f.events.focus, 1);
    show(); f.float.blur(); assert.equal(f.float.visible, false, 'another app or window took the focus');
    show(); f.float.configure({ enabled: false, width: 300 }); assert.equal(f.float.visible, false, 'the sidebar was pinned');
  } finally { mock.timers.reset(); }
});

test('the edge zone: near the left side of the window content, also past it, over the content height', () => {
  const content = { x: 100, y: 50, width: 1200, height: 800 };
  assert.equal(pointerAtEdge({ x: 100, y: 60 }, content), true);
  assert.equal(pointerAtEdge({ x: 100 + EDGE_INSIDE, y: 60 }, content), true);
  assert.equal(pointerAtEdge({ x: 101 + EDGE_INSIDE, y: 60 }, content), false);
  assert.equal(pointerAtEdge({ x: 100 - EDGE_OUTSIDE, y: 849 }, content), true, 'overshoot past a window away from the screen edge');
  assert.equal(pointerAtEdge({ x: 99 - EDGE_OUTSIDE, y: 60 }, content), false);
  assert.equal(pointerAtEdge({ x: 100, y: 49 }, content), false, 'above the content (title bar)');
});

test('an edge report shows the sidebar only when the pointer stays at the edge', () => {
  const f = floatFixture(); f.float.configure({ enabled: true, width: 280 });
  mock.timers.enable({ apis: ['setInterval', 'Date'] });
  try {
    // A pass on the way into the window: the pointer is already inside.
    f.pointer.x = 400; f.float.edge(); step(EDGE_SETTLE_MS * 2); assert.equal(f.float.visible, false, 'moved on into the window');
    // A fast move past the window side: the pointer comes back and stays.
    f.pointer.x = 20; f.float.edge(); step(EDGE_POLL_MS * 5); assert.equal(f.float.visible, false, 'far past the side');
    f.pointer.x = 70; step(EDGE_DWELL_MS - EDGE_POLL_MS); assert.equal(f.float.visible, false, 'not yet');
    step(EDGE_POLL_MS * 2); assert.equal(f.float.visible, true, 'overshoot, then rest near the edge');
    f.float.hide();
    // The pointer stays out of the zone (another app left of the window): no float, and the check stops.
    f.pointer.x = 20; f.float.edge(); step(EDGE_SETTLE_MS); f.pointer.x = 105; step(EDGE_DWELL_MS * 3);
    assert.equal(f.float.visible, false, 'the check ended');
    // Reports during a running check do nothing more; the page still loading waits within the settle time.
    f.window.children[0].webContents.loading = true;
    f.float.edge(); f.float.edge(); step(EDGE_DWELL_MS * 2); assert.equal(f.float.visible, false, 'page loads');
    f.window.children[0].webContents.loading = false; step(EDGE_POLL_MS); assert.equal(f.float.visible, true);
  } finally { mock.timers.reset(); }
});

test('the edge watcher reports each arrival once: into the zone, or out through the left side, with no button pressed', () => {
  const target = new EventEmitter(); target.addEventListener = (name, listener) => target.on(name, listener); target.removeEventListener = (name, listener) => target.off(name, listener);
  let requests = 0;
  const stop = watchSidebarEdge(target, () => requests++);
  target.emit('mousemove', { clientX: EDGE_WIDTH, buttons: 1 }); assert.equal(requests, 0, 'a text selection drag');
  target.emit('mousemove', { clientX: 30, buttons: 0 }); assert.equal(requests, 0);
  target.emit('mousemove', { clientX: EDGE_WIDTH, buttons: 0 }); assert.equal(requests, 1, 'at once: the main process decides');
  target.emit('mousemove', { clientX: 1, buttons: 0 }); assert.equal(requests, 1, 'one report per arrival');
  target.emit('mousemove', { clientX: 300, buttons: 0 }); target.emit('mousemove', { clientX: 0, buttons: 0 }); assert.equal(requests, 2);
  // A fast move leaves the page through its left side without a move inside the zone.
  target.emit('mousemove', { clientX: 300, buttons: 0 }); target.emit('mouseout', { clientX: -4, buttons: 0, relatedTarget: null }); assert.equal(requests, 3);
  target.emit('mouseout', { clientX: 2, buttons: 0, relatedTarget: {} }); assert.equal(requests, 3, 'moved between elements');
  target.emit('mouseout', { clientX: 500, buttons: 0, relatedTarget: null }); assert.equal(requests, 3, 'left through another side');
  target.emit('mouseout', { clientX: -2, buttons: 1, relatedTarget: null }); assert.equal(requests, 3, 'a drag');
  // Coming back in through the edge is a new arrival.
  target.emit('mousemove', { clientX: 3, buttons: 0 }); assert.equal(requests, 4);
  stop(); target.emit('mousemove', { clientX: 300, buttons: 0 }); target.emit('mousemove', { clientX: 0, buttons: 0 }); assert.equal(requests, 4);
});

test('the tab manager: the float page acts for the main window, gets its snapshot, and only a left-edge Session page asks', async () => {
  const window = windowFixture(), sent = [];
  const snapshot = { revision: 1, phase: 'connected', connectionKey: 'k', channels: [{ id: 'p', name: 'P' }], threads: [{ id: 'a', channelId: 'p', title: 'a', running: false }], messages: [], interactions: [], canLoadOlder: false };
  const service = { snapshot(id) { return { ...snapshot, selectedThreadId: id ?? snapshot.selectedThreadId }; }, selectThread(id) { snapshot.selectedThreadId = id; manager.sync(snapshot); return Promise.resolve(); },
    deactivateThread() {}, closeSessionPage() {}, hasConnection: key => key === 'k', connectionForChannel: () => 'k', activeGroupId: () => null, visibleConnectionKeys: () => new Set(['k']), selectGroupAt: () => false };
  const manager = new DesktopTabManager(window, service, '/app/main', () => {});
  const floatPage = new Contents();
  manager.float = { owns: contents => contents === floatPage, publish: shell => sent.push(shell) };
  await service.selectThread('a');
  const tab = [...manager.tabs.values()][0];
  assert.ok(sent.length > 0 && sent.at(-1).tabs?.length === 1, 'the float gets the main window snapshot');
  assert.equal(manager.isShellPage(window.webContents), true); assert.equal(manager.isShellPage(floatPage), true);
  assert.equal(manager.authorize(floatPage, floatPage.getURL()), undefined, 'trusted like the main window page');
  assert.equal(manager.isShellPage(tab.view.webContents), false);
  manager.setBounds({ x: 280, y: 40, width: 900, height: 700, visible: true });
  assert.equal(manager.atLeftEdge(tab.view.webContents), false, 'the sidebar is shown');
  manager.setBounds({ x: 0, y: 40, width: 1200, height: 700, visible: true });
  assert.equal(manager.atLeftEdge(tab.view.webContents), true);
  assert.equal(manager.atLeftEdge(floatPage), false);
});

test('wiring: the main window turns the float on, its commands reach only the main window, and Session pages watch the edge', async () => {
  const main = await readFile(new URL('../src/main/index.ts', import.meta.url), 'utf8');
  const workspace = await readFile(new URL('../src/renderer/native-workspace.tsx', import.meta.url), 'utf8');
  const index = await readFile(new URL('../src/renderer/index.tsx', import.meta.url), 'utf8');
  assert.match(main, /handle\('desktop:sidebar-float', \(event, value: unknown\) => \{\s*trustedSender\(event\); if \(event\.sender !== mainWindow\?\.webContents\) throw new Error\('Shell action required'\);/);
  assert.match(main, /if \(event\.sender === mainWindow\?\.webContents \|\| tabs\?\.atLeftEdge\(event\.sender\)\) sidebarFloat\?\.edge\(\);/);
  assert.match(main, /if \(!sidebarFloat\?\.owns\(event\.sender\)\) throw new Error\('Sidebar action required'\);\s*const command = sidebarCommand\(value\);\s*sidebarFloat\.hide\(\);/);
  assert.match(workspace, /const floatEnabled = sidebarHidden && !overlayOpen;/);
  assert.match(index, /if \(role === 'tab'\) watchSidebarEdge\(document,/);
  assert.match(index, /role === 'sidebar' \? <FloatingSidebar \/>/);
});
