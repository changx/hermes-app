import { WebContentsView, type BrowserWindow, type Rectangle, type WebContents } from 'electron';
import { join } from 'node:path';
import type { DesktopSnapshot, SidebarCommand, SidebarFloatState } from '../shared/desktop-api';
import { snapshotDelta } from '../shared/snapshot-delta';
import { markOverlay } from './view-stack';

/**
 * Floating sidebar (docs/desktop-sidebar-float.md). With the sidebar collapsed, the pointer at the window's
 * left edge shows the sidebar over the Session page; it hides when the pointer leaves it.
 *
 * Session pages are native views that cover the main window's HTML, so the floating sidebar is its own
 * native view above them. Its page renders only the sidebar and acts like the main window's page.
 */

/** Transparent strip right of the sidebar for its shadow. */
export const FLOAT_SHADOW = 16;
/** Pointer checks while the sidebar floats; it hides after the pointer stays outside for `FLOAT_LEAVE_TICKS` checks. */
export const FLOAT_POLL_MS = 80;
export const FLOAT_LEAVE_TICKS = 3;
const MIN_WIDTH = 160, MAX_WIDTH = 1200;
/**
 * Edge zone in screen pixels: `EDGE_INSIDE` into the window content and `EDGE_OUTSIDE` past its left side, so
 * overshooting a window that does not touch the screen edge still counts. The sidebar shows after the pointer
 * stays in the zone for `EDGE_DWELL_MS`; a pass on the way elsewhere does not show it.
 */
export const EDGE_INSIDE = 14;
export const EDGE_OUTSIDE = 48;
export const EDGE_DWELL_MS = 60;
/** Pointer checks after an edge report, and how long the pointer may take to settle in the zone. */
export const EDGE_POLL_MS = 20;
export const EDGE_SETTLE_MS = 600;

/** The pointer (screen coordinates) is in the edge zone: the window content's height, near its left side. */
export function pointerAtEdge(pointer: { x: number; y: number }, content: Rectangle): boolean {
  return pointer.x >= content.x - EDGE_OUTSIDE && pointer.x <= content.x + EDGE_INSIDE && pointer.y >= content.y && pointer.y < content.y + content.height;
}

/** The pointer (screen coordinates) is over the floating sidebar, or in the edge zone left of it. */
export function pointerOverFloat(pointer: { x: number; y: number }, content: Rectangle, width: number): boolean {
  return pointer.x >= content.x - EDGE_OUTSIDE && pointer.x < content.x + width && pointer.y >= content.y && pointer.y < content.y + content.height;
}

/** Validates the main window's float state: a width in pixels and an on/off switch. */
export function sidebarFloatState(value: unknown): SidebarFloatState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid desktop request');
  const state = value as Record<string, unknown>;
  if (typeof state.enabled !== 'boolean' || typeof state.width !== 'number' || !Number.isFinite(state.width)) throw new Error('Invalid desktop request');
  return { enabled: state.enabled, width: Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, state.width))) };
}

/** Validates a floating sidebar request for the main window's page. */
export function sidebarCommand(value: unknown): SidebarCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid desktop request');
  const command = value as Record<string, unknown>, id = (key: string) => {
    const text = command[key];
    if (typeof text !== 'string' || !text || text.length > 200) throw new Error('Invalid desktop request');
    return text;
  };
  switch (command.kind) {
    case 'pin': case 'search': case 'create-project': return { kind: command.kind };
    case 'rename': case 'labels': return { kind: command.kind, threadId: id('threadId') };
    case 'project': return { kind: 'project', channelId: id('channelId') };
    default: throw new Error('Invalid desktop request');
  }
}

export type SidebarFloatHost = {
  window: BrowserWindow;
  directory: string;
  secure(contents: WebContents): void;
  shortcuts(contents: WebContents): void;
  /** The main window's snapshot, as its page gets it. */
  snapshot(): DesktopSnapshot;
  /** Pointer position in screen coordinates. */
  pointer(): { x: number; y: number };
  /** The floating sidebar hid while its page had the keyboard focus. */
  restoreFocus(): void;
  hidden?(): void;
};

export class SidebarFloat {
  private view?: WebContentsView;
  private state: SidebarFloatState = { enabled: false, width: 280 };
  private shown = false;
  private baseline?: DesktopSnapshot;
  private timer?: ReturnType<typeof setInterval>;
  private outside = 0;
  /** Pointer checks after an edge report; runs at most `EDGE_SETTLE_MS`. */
  private edgeTimer?: ReturnType<typeof setInterval>;
  /** Native menus opened from the floating sidebar; it stays while one is open. */
  private menus = 0;

  constructor(private readonly host: SidebarFloatHost) {}

  get visible(): boolean { return this.shown; }
  get contents(): WebContents | undefined { return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : undefined; }
  owns(contents: WebContents): boolean { return !!contents && contents === this.contents; }

  /** The main window's page reports whether the sidebar is collapsed and its width. */
  configure(state: SidebarFloatState): void {
    this.state = state;
    if (!state.enabled) { this.hide(); return; }
    // Load the page ahead of time, so the first float shows without a page load.
    this.create();
    if (this.shown) this.place();
  }

  /**
   * A page reports the pointer at the window's left edge. Shows the sidebar when the pointer stays in the edge zone
   * for `EDGE_DWELL_MS`. A pointer that moves into the window stops the check; one outside the zone may come back
   * within `EDGE_SETTLE_MS`.
   */
  edge(): void {
    if (!this.state.enabled || this.shown || this.edgeTimer || this.host.window.isDestroyed()) return;
    const started = Date.now(); let since: number | undefined;
    const tick = () => {
      const window = this.host.window;
      if (!this.state.enabled || this.shown || window.isDestroyed() || !window.isVisible() || window.isMinimized()) { this.stopEdge(); return; }
      const now = Date.now(), pointer = this.host.pointer(), content = window.getContentBounds();
      if (pointerAtEdge(pointer, content)) {
        since ??= now;
        const view = this.create();
        // The page still loads (first use, or after a crash): wait, within the settle time.
        if (now - since >= EDGE_DWELL_MS && view && !view.webContents.isLoading()) { this.stopEdge(); this.show(view); return; }
      } else {
        since = undefined;
        const inside = pointer.x > content.x + EDGE_INSIDE && pointer.x < content.x + content.width && pointer.y >= content.y && pointer.y < content.y + content.height;
        if (inside) { this.stopEdge(); return; }
      }
      if (now - started >= EDGE_SETTLE_MS) this.stopEdge();
    };
    this.edgeTimer = setInterval(tick, EDGE_POLL_MS);
    tick();
  }

  private stopEdge(): void { if (this.edgeTimer) { clearInterval(this.edgeTimer); this.edgeTimer = undefined; } }

  private show(view: WebContentsView): void {
    this.shown = true; this.outside = 0;
    // The newest snapshot first, then show: the page never shows an old list.
    this.baseline = undefined; this.publish(this.host.snapshot());
    // Adding a child view again moves it above the Session pages.
    this.host.window.contentView.addChildView(view);
    this.place(); view.setVisible(true);
    this.timer = setInterval(() => this.check(), FLOAT_POLL_MS);
  }

  hide(): void {
    this.stopEdge();
    if (!this.shown) return;
    this.shown = false; this.outside = 0; this.menus = 0;
    if (this.timer) { clearInterval(this.timer); this.timer = undefined; }
    const view = this.view, focused = !!view && !view.webContents.isDestroyed() && view.webContents.isFocused();
    view?.setVisible(false);
    this.host.hidden?.();
    if (focused) this.host.restoreFocus();
  }

  /** The window lost focus (another app or window): hide, unless a menu of the floating sidebar is open. */
  blur(): void { if (this.menus === 0) this.hide(); }

  /** A native menu of the floating sidebar opened; call the result when it closes. */
  holdForMenu(): () => void {
    this.menus++; let released = false;
    return () => { if (!released) { released = true; this.menus = Math.max(0, this.menus - 1); this.outside = 0; } };
  }

  /** Snapshots go to the floating sidebar only while it shows. */
  publish(shell: DesktopSnapshot): void {
    const contents = this.contents;
    if (!this.shown || !contents) return;
    contents.send('desktop:snapshot', this.baseline ? snapshotDelta(this.baseline, shell) : shell); this.baseline = shell;
  }

  dispose(): void {
    this.hide();
    const view = this.view; this.view = undefined;
    if (!view) return;
    if (!this.host.window.isDestroyed()) this.host.window.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  }

  private create(): WebContentsView | undefined {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view;
    if (this.host.window.isDestroyed()) return undefined;
    const view = new WebContentsView({ webPreferences: { preload: join(this.host.directory, '../preload/index.cjs'),
      additionalArguments: ['--hermes-sidebar-view'], nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, webviewTag: false, allowRunningInsecureContent: false } });
    // Transparent: the strip right of the sidebar shows its shadow over the Session page.
    view.setBackgroundColor('#00000000');
    this.view = view; markOverlay(view);
    this.host.window.contentView.addChildView(view); view.setVisible(false);
    this.host.secure(view.webContents);
    this.host.shortcuts(view.webContents);
    view.webContents.on('render-process-gone', () => this.hide());
    void view.webContents.loadFile(join(this.host.directory, '../renderer/index.html'));
    return view;
  }

  private place(): void {
    const view = this.view; if (!view || this.host.window.isDestroyed()) return;
    const [width, height] = this.host.window.getContentSize();
    view.setBounds({ x: 0, y: 0, width: Math.min(width, this.state.width + FLOAT_SHADOW), height });
  }

  private check(): void {
    if (!this.shown) return;
    const window = this.host.window;
    if (window.isDestroyed() || !window.isVisible() || window.isMinimized()) { this.hide(); return; }
    if (this.menus > 0 || pointerOverFloat(this.host.pointer(), window.getContentBounds(), this.state.width)) { this.outside = 0; return; }
    if (++this.outside >= FLOAT_LEAVE_TICKS) this.hide();
  }
}
