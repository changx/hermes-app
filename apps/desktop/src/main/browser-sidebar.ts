import { app, BrowserWindow, dialog, ipcMain, screen, shell, session as electronSession, WebContentsView, type Session, type WebContents } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { DesktopBrowserMode, DesktopBrowserState, DesktopSnapshot } from '../shared/desktop-api';
import { snapshotDelta } from '../shared/snapshot-delta';
import { browserUrl, chromeUserAgent, GALLERY_PATH, galleryItemPath, galleryPage, pdfExtension, pdfViewerResource, PREVIEW_ASSET_PATH, previewAssetType, previewResponse, unavailableResponse, type GalleryEntry, type PreviewDocument } from '../shared/browser-policy';
import { isSystemBrowserUrl, opensInSystemBrowser } from './security';
import { MediaFile } from './media-file';
import { StreamedPreview } from './streamed-preview';
import { addPageView } from './view-stack';
import { httpAuthChallenge, httpAuthKey, type HttpAuthChallenge, type HttpCredentials } from './http-auth-window';

// The app's own preview files (Markdown renderer, KaTeX, styles) next to the main bundle.
const previewAssets = join(__dirname, '..', 'renderer');
function previewAsset(path: string): Response {
  const name = path.slice(PREVIEW_ASSET_PATH.length), type = previewAssetType(name);
  if (!type) return new Response('Not found', { status: 404 });
  try { return new Response(readFileSync(join(previewAssets, name)), { headers: { 'Content-Type': type + (type.startsWith('text/') ? '; charset=utf-8' : ''), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } }); }
  catch { return new Response('Not found', { status: 404 }); }
}
import { BrowserControlError, blockedSubresource, clientHints, CONTROL_TEXT, InputLedger, keyFor, navigable, validUserAgentData, withClientHints, type BrowserAction, type BrowserControlState, type UserAgentData } from '../shared/browser-control';

type Bounds = { x: number; y: number; width: number; height: number; visible: boolean };
/** Gallery items download when their slide comes near and stay in memory up to this size (least recently used go first). */
const GALLERY_CACHE_BYTES = 64 * 1024 * 1024;
/** Streamed video and audio files a gallery keeps on disk (least recently used go first). */
const GALLERY_MEDIA_FILES = 4;
/** Largest trackpad pinch zoom of a browser tab (Chrome allows 5x as well). */
const MAX_PINCH_ZOOM = 5;
/** Streamed from its source with Range (StreamedPreview), in memory (PreviewDocument), or — for a server
 * without ranges — video/audio streamed from a cache file on disk (MediaFile). */
type PreviewItem = PreviewDocument | MediaFile | StreamedPreview;
type GalleryState = { entries: readonly GalleryEntry[]; start: number; load: (index: number) => Promise<PreviewItem | undefined>; cache: Map<number, PreviewItem>; pending: Map<number, Promise<PreviewItem | undefined>>; bytes: number };
type PreviewState = { host: string; file?: PreviewItem; gallery?: GalleryState; resolve?: (name: string) => Promise<PreviewItem | undefined>; resources: Map<string, PreviewItem>; pending: Map<string, Promise<PreviewItem | undefined>>; size: number; closed?: boolean };
const memoryBytes = (item: PreviewItem) => 'bytes' in item ? item.bytes.byteLength : 0;
const release = (item: PreviewItem | undefined) => { if (item && 'dispose' in item) item.dispose(); };
const itemResponse = (item: PreviewItem, rawAsset: boolean, range: string | null): Response | Promise<Response> =>
  item instanceof StreamedPreview ? item.response(rawAsset, range) : item instanceof MediaFile ? item.response(range) : previewResponse(item, rawAsset, range);
/** Ends a preview: stops its downloads and deletes its media cache files. */
function closePreview(doc: PreviewState | undefined): void {
  if (!doc || doc.closed) return;
  doc.closed = true; release(doc.file);
  for (const item of doc.gallery?.cache.values() ?? []) release(item);
  for (const item of doc.resources.values()) release(item);
  doc.gallery?.cache.clear(); doc.resources.clear();
}
async function galleryItem(doc: PreviewState, gallery: GalleryState, index: number): Promise<PreviewItem | undefined> {
  const hit = gallery.cache.get(index);
  if (hit) { gallery.cache.delete(index); gallery.cache.set(index, hit); return hit; }
  let pending = gallery.pending.get(index);
  if (!pending) {
    pending = gallery.load(index).catch(() => undefined).finally(() => gallery.pending.delete(index));
    gallery.pending.set(index, pending);
  }
  const file = await pending;
  if (file && doc.closed) { release(file); return undefined; }
  if (file && !gallery.cache.has(index)) {
    gallery.cache.set(index, file); gallery.bytes += memoryBytes(file);
    let media = [...gallery.cache.values()].filter(item => item instanceof MediaFile).length;
    for (const [key, value] of gallery.cache) {
      if (gallery.bytes <= GALLERY_CACHE_BYTES && media <= GALLERY_MEDIA_FILES) break;
      if (key === index) continue;
      if (value instanceof MediaFile) { if (media <= GALLERY_MEDIA_FILES) continue; media--; value.dispose(); }
      else if (gallery.bytes <= GALLERY_CACHE_BYTES) continue;
      gallery.cache.delete(key); gallery.bytes -= memoryBytes(value);
    }
  }
  return gallery.cache.get(index) ?? file;
}
type PageState = Omit<DesktopBrowserState, 'tabs' | 'activeTab'>;
/** One browser tab: its own page, history, preview and Agent control. */
type Page = {
  id: string; group: SessionBrowser; view: WebContentsView; state: PageState; document?: PreviewState; generation: number; previewRequest: number;
  /** This tab shows the Session's attachment previews; the next preview replaces it. */ preview: boolean;
  control?: BrowserControlState; ledger: InputLedger; idle?: NodeJS.Timeout; resume: Set<() => void>; handoff?: () => void; action?: AbortController;
  requests: Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>;
  /** The page may play sound: its browser is in view (see `audible`). */ audible?: boolean;
};
/** Tabs per Session browser. Each tab is a separate page process. */
export const MAX_BROWSER_TABS = 20;
// Run in every frame of a browser that went out of view (frames of other sites have their own document).
const PICTURE_IN_PICTURE = '!!document.pictureInPictureElement';
const PAUSE_MEDIA = 'document.querySelectorAll("video, audio").forEach(media => { try { media.pause(); } catch {} })';
const TAB_LIMIT_TEXT = `This browser has ${MAX_BROWSER_TABS} tabs. Close a tab to open another.`;
const BLANK_TITLE = 'Browser';
/** A tab with no page: a new link or preview opens in it instead of in another tab. */
const isBlank = (page: Page) => !page.document && !page.state.url && !page.state.loading && page.state.title === BLANK_TITLE;

/** One Session's browser: its tabs and, in separate-window mode, its own window. */
export class SessionBrowser {
  readonly pages: Page[] = [];
  active!: Page;
  /** The tab Hermes works on while it holds control of the browser. */
  agent?: Page;
  /** Separate-window mode: this Session's own browser window and its page slot. */
  window?: BrowserWindow; slot?: Bounds; windowBaseline?: DesktopSnapshot; windowRevision = 0;
  private cached?: DesktopBrowserState;
  constructor(readonly id: string, readonly partition: string) {}
  /** The front tab's page. */
  get view(): WebContentsView { return this.active.view; }
  /** The front tab's state and the tab list. */
  get state(): DesktopBrowserState {
    return this.cached ??= { ...this.active.state, activeTab: this.active.id,
      tabs: this.pages.map(page => ({ id: page.id, title: isBlank(page) ? 'New tab' : page.state.title || BLANK_TITLE, loading: page.state.loading, blank: isBlank(page), ...(page.control ? { control: page.control } : {}) })) };
  }
  invalidate(): void { this.cached = undefined; }
}
type SessionState = { session: Session; pages: Set<Page>; decisions: Map<string, boolean>; asking: Map<string, Promise<boolean>>; signingIn: Map<string, Promise<HttpCredentials | undefined>>;
  /** Certificates the user accepted, as `host|fingerprint`, until quit. */ trusted: Set<string>; trusting: Map<string, Promise<boolean>> };
type LoginCallback = (username?: string, password?: string) => void;

/** Logins persist per Project (Channel); see docs/desktop-browser-control.md. */
export function browserPartition(connectionKey?: string, channelId?: string): string {
  const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 20);
  return `persist:hermes-browser-${digest(connectionKey || 'local')}-${channelId ? digest(channelId) : 'default'}`;
}

const AGENT_IDLE_MS = 20_000;
const TAKEOVER_WAIT_MS = 290_000;
const BACKGROUND_SIZE = { width: 1024, height: 768 };
const SAFE_PERMISSIONS = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'keyboardLock']);
const PERMISSION_TEXT: Record<string, string> = {
  media: 'use your camera or microphone', geolocation: 'know your location', notifications: 'show notifications',
  'clipboard-read': 'see text and images you copy', midi: 'use MIDI devices', midiSysex: 'use MIDI devices',
  openExternal: 'open another app', 'display-capture': 'share your screen', hid: 'connect to a device', serial: 'connect to a device',
  usb: 'connect to a device', 'idle-detection': 'know when you are away', 'storage-access': 'use its cookies on this site',
  'top-level-storage-access': 'use its cookies on this site', 'window-management': 'place windows on your screens',
};

const sessions = new Map<string, SessionState>();
const byContents = new Map<number, { owner: DesktopBrowserSidebar; page: Page }>();
let owner: DesktopBrowserSidebar | undefined;
let ipcReady = false;
let userAgentData: UserAgentData | undefined;
let userAgentLoaded = false;
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const originOf = (value: string | undefined) => { try { const url = new URL(value ?? ''); return /^https?:$/.test(url.protocol) ? url.origin : undefined; } catch { return undefined; } };

function userAgentFile(): string | undefined { try { return join(app.getPath('userData'), 'browser-user-agent.json'); } catch { return undefined; } }
function hints(): Record<string, string> | undefined {
  if (!userAgentLoaded) {
    userAgentLoaded = true;
    try { const file = userAgentFile(), saved = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined; if (saved?.chrome === process.versions.chrome) userAgentData = validUserAgentData(saved.data); } catch { /* Learned again from the next page. */ }
  }
  return userAgentData ? clientHints(userAgentData) : undefined;
}
function learnUserAgent(value: unknown): void {
  const data = validUserAgentData(value);
  if (!data || JSON.stringify(data) === JSON.stringify(userAgentData)) return;
  userAgentData = data; userAgentLoaded = true;
  try { const file = userAgentFile(); if (file) writeFileSync(file, JSON.stringify({ chrome: process.versions.chrome, data })); } catch { /* Kept in memory. */ }
}

function registerIpc(): void {
  if (ipcReady) return; ipcReady = true;
  // Only the main frame of a browser pane may answer, and only its own pending requests.
  ipcMain.on('hermes-browser:response', (event, message: { id?: unknown; ok?: unknown; result?: unknown; code?: unknown; message?: unknown }) => {
    const entry = byContents.get(event.sender.id);
    if (!entry || event.senderFrame !== event.sender.mainFrame || typeof message?.id !== 'string') return;
    const request = entry.page.requests.get(message.id); if (!request) return;
    entry.page.requests.delete(message.id); clearTimeout(request.timer);
    if (message.ok === true) request.resolve(message.result);
    else request.reject(new BrowserControlError(typeof message.code === 'string' ? message.code.slice(0, 40) : 'failed', typeof message.message === 'string' ? message.message.slice(0, 300) : 'The page could not be read.'));
  });
  ipcMain.on('hermes-browser:user-agent', (event, value: unknown) => { if (byContents.has(event.sender.id) && event.senderFrame === event.sender.mainFrame) learnUserAgent(value); });
}

function uniqueDownload(directory: string, name: string): string {
  const safe = basename(name).replace(/[\\/:\x00-\x1f]/g, '_') || 'download', ext = extname(safe), stem = safe.slice(0, safe.length - ext.length);
  let candidate = join(directory, safe);
  for (let i = 1; existsSync(candidate) && i < 1000; i++) candidate = join(directory, `${stem} (${i})${ext}`);
  return candidate;
}

type WindowPreference = { mode: DesktopBrowserMode; bounds?: { x: number; y: number; width: number; height: number } };
/** Chromium net errors -200 to -299 are certificate errors (for example -202, ERR_CERT_AUTHORITY_INVALID). */
const certificateError = (code: number) => code <= -200 && code > -300;
const failure = (code: number | undefined) => code !== undefined && code <= -200 && code > -300
  ? 'The site’s certificate is not trusted, so the page did not open. Reload to choose again.' : 'The page could not be loaded. Check the address or reload.';
const DEFAULT_WINDOW = { width: 1100, height: 820 };
const CASCADE = 28;

export type BrowserSidebarOptions = {
  /** Separate browser windows: their toolbar renderer (index.html) and its preload. */
  windowRenderer?: { html: string; preload: string; secure?: (contents: WebContents) => void };
  /** Device-local mode and window placement. Tests replace it. */
  preferenceFile?: () => string | undefined;
  /** Called when a separate browser window gains or loses focus. */
  focusChanged?: () => void;
  /** Resolves the persistent partition for a tab (per Project). */
  partitionFor?: (tabId: string) => string;
  /** Asks the user about a site permission. Tests replace it. */
  askPermission?: (host: string, text: string) => Promise<boolean>;
  /** Asks the user for an HTTP (401/407) username and password. Without it, sign-in is cancelled. */
  signIn?: (parent: BrowserWindow, challenge: HttpAuthChallenge) => Promise<HttpCredentials | undefined>;
  /** Asks the user to open a site whose certificate is not trusted. Tests replace it. */
  askCertificate?: (parent: BrowserWindow, host: string) => Promise<boolean>;
  downloadsDirectory?: () => string;
  preload?: string;
  /** Preload of sign-in popups: Chrome's page objects only. */
  popupPreload?: string;
};

export type BrowserTabAction = 'new' | 'select' | 'close' | 'next' | 'previous';

export class DesktopBrowserSidebar {
  /** One browser per Session tab, keyed by the Session tab ID. */
  readonly browsers = new Map<string, SessionBrowser>();
  private bounds: Bounds = { x: 0, y: 48, width: 0, height: 0, visible: false };
  private active?: string;
  private visible = false;
  private closed = false;
  private preference: WindowPreference;
  private saveTimer?: NodeJS.Timeout;
  constructor(private readonly window: BrowserWindow, private readonly notify: () => void, private readonly shortcuts?: (contents: WebContents, skip?: () => boolean) => void, readonly options: BrowserSidebarOptions = {}) {
    owner = this; registerIpc(); this.preference = this.loadPreference();
  }
  private changed(): void { this.notify(); this.publishWindows(); }
  private alive(page: Page): boolean { return this.browsers.get(page.group.id) === page.group && page.group.pages.includes(page); }

  // -- Built-in sidebar or one separate window per Session ------------------------------------

  get mode(): DesktopBrowserMode { return this.preference.mode; }
  private preferenceFile(): string | undefined {
    if (this.options.preferenceFile) return this.options.preferenceFile();
    try { return join(app.getPath('userData'), 'browser-window.json'); } catch { return undefined; }
  }
  private loadPreference(): WindowPreference {
    try {
      const file = this.preferenceFile(), saved = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
      const bounds = saved?.bounds, valid = bounds && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(bounds[key])) && bounds.width >= 320 && bounds.height >= 240;
      return { mode: saved?.mode === 'window' ? 'window' : 'sidebar', ...(valid ? { bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } } : {}) };
    } catch { return { mode: 'sidebar' }; }
  }
  private savePreference(): void {
    clearTimeout(this.saveTimer); this.saveTimer = undefined;
    try { const file = this.preferenceFile(); if (file) writeFileSync(file, JSON.stringify(this.preference)); } catch { /* Kept for this run. */ }
  }
  /** Moves every open page between the main window and separate windows. Pages are never reloaded. */
  setMode(mode: DesktopBrowserMode): void {
    if (mode !== 'sidebar' && mode !== 'window') throw new Error('Invalid browser mode');
    if (this.closed || mode === this.preference.mode) return;
    this.preference = { ...this.preference, mode }; this.savePreference();
    for (const group of this.browsers.values()) {
      if (mode === 'window') this.openWindow(group);
      else this.closeWindow(group, true);
    }
    this.layout(this.active, this.visible); this.changed();
  }
  private host(group: SessionBrowser): BrowserWindow { return group.window && !group.window.isDestroyed() ? group.window : this.window; }
  /** Placement for a new window: the remembered one, cascaded past windows already open, kept on a screen. */
  private placement(): { x?: number; y?: number; width: number; height: number } {
    const saved = this.preference.bounds, open = [...this.browsers.values()].filter(group => group.window && !group.window.isDestroyed()).length;
    if (!saved) return { ...DEFAULT_WINDOW };
    const shifted = { ...saved, x: saved.x + open * CASCADE, y: saved.y + open * CASCADE };
    try {
      const area = screen.getDisplayMatching(shifted).workArea;
      if (shifted.x + 80 > area.x + area.width || shifted.y + 80 > area.y + area.height) return { ...saved };
    } catch { /* Screen information is unavailable before ready; use the saved place. */ }
    return shifted;
  }
  private openWindow(group: SessionBrowser): void {
    if (group.window && !group.window.isDestroyed()) return;
    const renderer = this.options.windowRenderer;
    const win = new BrowserWindow({ ...this.placement(), minWidth: 420, minHeight: 320, show: false, title: group.active.state.title || BLANK_TITLE, backgroundColor: '#f3f4f6', autoHideMenuBar: true,
      webPreferences: { ...(renderer ? { preload: renderer.preload } : {}), additionalArguments: ['--hermes-browser-view'], nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, allowRunningInsecureContent: false } });
    group.window = win; group.slot = undefined; group.windowBaseline = undefined;
    for (const page of group.pages) { this.window.contentView.removeChildView(page.view); win.contentView.addChildView(page.view); }
    renderer?.secure?.(win.webContents);
    // The page title belongs to the window title bar; the toolbar page never renames it.
    win.on('page-title-updated', event => event.preventDefault());
    win.webContents.on('before-input-event', (event, input) => this.windowShortcut(group, event, input));
    win.webContents.on('did-start-loading', () => { group.windowBaseline = undefined; });
    // Shown without focus: Agent work and previews never take the keyboard from the user.
    win.once('ready-to-show', () => { if (!win.isDestroyed() && group.window === win) win.showInactive(); });
    const remember = () => { if (win.isDestroyed() || win.isMinimized() || win.isFullScreen() || win.isMaximized()) return; this.preference = { ...this.preference, bounds: win.getBounds() }; clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.savePreference(), 400); };
    win.on('resize', remember); win.on('move', remember);
    win.on('focus', () => this.options.focusChanged?.()); win.on('blur', () => this.options.focusChanged?.());
    // Closing the window closes this Session's browser and all its tabs, like the sidebar's close button.
    // Never prevent this close: on macOS, quit closes this window first and a prevented close cancels the quit.
    win.on('close', () => {
      if (group.window !== win || this.browsers.get(group.id) !== group) return;
      for (const page of group.pages) win.contentView.removeChildView(page.view);
      group.window = undefined; group.slot = undefined; group.windowBaseline = undefined;
      this.remove(group.id); this.changed();
    });
    if (renderer) void win.loadFile(renderer.html); else win.showInactive();
  }
  /** Ends separate-window hosting. With `keep`, the pages move back into the main window. */
  private closeWindow(group: SessionBrowser, keep: boolean): void {
    const win = group.window; group.window = undefined; group.slot = undefined; group.windowBaseline = undefined;
    if (!win || win.isDestroyed()) return;
    for (const page of group.pages) {
      win.contentView.removeChildView(page.view);
      if (keep && !this.window.isDestroyed()) { addPageView(this.window, page.view); page.view.setVisible(false); }
    }
    win.destroy();
  }
  private windowShortcut(group: SessionBrowser, event: Electron.Event, input: Electron.Input): void {
    if (input.type !== 'keyDown' || !(input.meta || input.control) || input.alt || !group.window) return;
    const key = input.key.toLowerCase();
    // Ctrl+Tab / Ctrl+Shift+Tab: next / previous tab of this window.
    if (key === 'tab' && input.control) { event.preventDefault(); this.tab(group.id, input.shift ? 'previous' : 'next'); return; }
    if (input.isAutoRepeat) return;
    // Cmd/Ctrl+W closes the front tab; with one tab left, the window. Never a workspace tab.
    if (key === 'w' && !input.shift) { event.preventDefault(); if (group.pages.length > 1) this.tab(group.id, 'close', group.active.id); else group.window.close(); return; }
    // Cmd/Ctrl+T opens a new tab in this window.
    if (key === 't' && !input.shift) { event.preventDefault(); this.tab(group.id, 'new'); }
  }
  /** Shows a Session's separate window without taking focus. */
  reveal(id: string): void {
    const win = this.browsers.get(id)?.window;
    if (win && !win.isDestroyed() && !win.isVisible() && !win.webContents.isLoading()) win.showInactive();
  }
  ownsWindow(contents: WebContents): boolean { return !!this.paneForWindow(contents); }
  /** The Session tab ID whose separate browser window has this toolbar page. */
  paneForWindow(contents: WebContents): string | undefined {
    for (const group of this.browsers.values()) if (group.window && !group.window.isDestroyed() && group.window.webContents === contents) return group.id;
    return undefined;
  }
  focusedPane(): string | undefined {
    for (const group of this.browsers.values()) if (group.window && !group.window.isDestroyed() && group.window.isFocused()) return group.id;
    return undefined;
  }
  /** Page area reported by a separate window's toolbar renderer. */
  setWindowBounds(contents: WebContents, bounds: Bounds): void {
    const id = this.paneForWindow(contents), group = id ? this.browsers.get(id) : undefined;
    if (!group?.window) throw new Error('Browser window unavailable');
    for (const key of ['x', 'y', 'width', 'height'] as const) if (!Number.isFinite(bounds[key]) || bounds[key] < 0) throw new Error('Invalid browser bounds');
    const [width, height] = group.window.getContentSize(), x = Math.min(width, Math.round(bounds.x)), y = Math.min(height, Math.round(bounds.y));
    group.slot = { x, y, width: Math.min(width - x, Math.round(bounds.width)), height: Math.min(height - y, Math.round(bounds.height)), visible: true };
    this.layout(this.active, this.visible);
  }
  /** The separate window's renderer sees only its own browser state, never conversation content. */
  windowSnapshot(contents: WebContents): DesktopSnapshot {
    const id = this.paneForWindow(contents), group = id ? this.browsers.get(id) : undefined;
    if (!group) throw new Error('Browser window unavailable');
    if (!group.windowBaseline) group.windowBaseline = this.nextWindowSnapshot(group);
    return group.windowBaseline;
  }
  private nextWindowSnapshot(group: SessionBrowser): DesktopSnapshot {
    return { revision: ++group.windowRevision, phase: 'connected', connectionState: 'online', connectionLabel: '', channels: [], threads: [], messages: [], interactions: [], canLoadOlder: false, browser: group.state, browserMode: this.preference.mode };
  }
  private publishWindows(): void {
    for (const group of this.browsers.values()) {
      const win = group.window;
      if (!win || win.isDestroyed()) continue;
      const title = group.active.state.title || BLANK_TITLE;
      if (win.getTitle() !== title) win.setTitle(title);
      if (!group.windowBaseline || win.webContents.isDestroyed()) continue;
      const next = this.nextWindowSnapshot(group);
      win.webContents.send('desktop:snapshot', snapshotDelta(group.windowBaseline, next)); group.windowBaseline = next;
    }
  }
  state(id?: string): DesktopBrowserState | undefined { return id ? this.browsers.get(id)?.state : undefined; }
  private update(page: Page, patch: Partial<PageState>): void {
    if (!this.alive(page) || this.closed) return;
    page.state = { ...page.state, ...patch }; page.group.invalidate(); this.changed();
  }
  private ask(host: string, text: string): Promise<boolean> {
    if (this.options.askPermission) return this.options.askPermission(host, text);
    const parent = this.window.isDestroyed() ? undefined : this.window;
    const box = { type: 'question' as const, buttons: ['Allow', 'Don’t Allow'], defaultId: 1, cancelId: 1, message: `${host} wants to ${text}.`, detail: 'Hermes remembers your choice until you quit.' };
    return (parent ? dialog.showMessageBox(parent, box) : dialog.showMessageBox(box)).then(result => result.response === 0, () => false);
  }
  /** HTTP authentication (401, or 407 from a proxy): one sheet per server and realm. Chromium keeps accepted credentials until quit. */
  private signIn(shared: SessionState, parent: () => BrowserWindow, event: Electron.Event, url: string, info: Electron.AuthInfo, callback: LoginCallback): void {
    const ask = this.options.signIn;
    if (!ask) return; // Electron cancels the request.
    event.preventDefault();
    const key = httpAuthKey(info);
    let pending = shared.signingIn.get(key);
    if (!pending) {
      pending = ask(parent(), httpAuthChallenge(url, info)).catch(() => undefined).finally(() => shared.signingIn.delete(key));
      shared.signingIn.set(key, pending);
    }
    void pending.then(credentials => { try { if (credentials) callback(credentials.username, credentials.password); else callback(); } catch { /* The page is gone. */ } });
  }
  /**
   * A certificate that is not trusted (self-signed, as on routers and other devices without a domain name):
   * the user decides, as with "Proceed" in Chrome. The choice applies to this host and certificate, per partition, until quit.
   * Resources from other hosts with untrusted certificates are refused without asking.
   */
  private trustCertificate(shared: SessionState, parent: () => BrowserWindow, event: Electron.Event, url: string, certificate: Electron.Certificate, callback: (trust: boolean) => void, isMainFrame: boolean): void {
    event.preventDefault();
    const answer = (trust: boolean) => { try { callback(trust); } catch { /* The page is gone. */ } };
    let host: string;
    try { const parsed = new URL(url); if (parsed.protocol !== 'https:' && parsed.protocol !== 'wss:') return answer(false); host = parsed.host; } catch { return answer(false); }
    const key = `${host}|${certificate.fingerprint}`;
    if (shared.trusted.has(key)) return answer(true);
    if (!isMainFrame) return answer(false);
    let pending = shared.trusting.get(key);
    if (!pending) {
      pending = this.askCertificate(parent(), host).catch(() => false).then(trust => { if (trust) shared.trusted.add(key); shared.trusting.delete(key); return trust; });
      shared.trusting.set(key, pending);
    }
    void pending.then(answer);
  }
  private askCertificate(parent: BrowserWindow, host: string): Promise<boolean> {
    if (this.options.askCertificate) return this.options.askCertificate(parent, host);
    const box = { type: 'warning' as const, buttons: ['Cancel', 'Open Anyway'], defaultId: 0, cancelId: 0, message: `The certificate of ${host} is not trusted.`,
      detail: 'The site may use a self-signed certificate, as many routers and other devices do. Someone could also be pretending to be this site. Open it only if you know this device or site.\n\nHermes remembers your choice for this certificate until you quit.' };
    return (parent.isDestroyed() ? dialog.showMessageBox(box) : dialog.showMessageBox(parent, box)).then(result => result.response === 1, () => false);
  }
  private sessionFor(partition: string): SessionState {
    const existing = sessions.get(partition); if (existing) return existing;
    const session = electronSession.fromPartition(partition);
    const state: SessionState = { session, pages: new Set(), decisions: new Map(), asking: new Map(), signingIn: new Map(), trusted: new Set(), trusting: new Map() };
    sessions.set(partition, state);
    session.setUserAgent(chromeUserAgent(process.platform, process.versions.chrome));
    const decide = (permission: string, origin: string | undefined): Promise<boolean> => {
      if (SAFE_PERMISSIONS.has(permission)) return Promise.resolve(true);
      if (!origin || !PERMISSION_TEXT[permission]) return Promise.resolve(false);
      const key = `${origin}|${permission}`, known = state.decisions.get(key);
      if (known !== undefined) return Promise.resolve(known);
      let pending = state.asking.get(key);
      if (!pending) {
        const current = owner && !owner.closed ? owner : this;
        pending = current.ask(new URL(origin).host, PERMISSION_TEXT[permission]).then(allowed => { state.decisions.set(key, allowed); state.asking.delete(key); return allowed; });
        state.asking.set(key, pending);
      }
      return pending;
    };
    session.setPermissionRequestHandler((contents, permission, callback, details) => { void decide(permission, originOf((details as { requestingUrl?: string }).requestingUrl ?? contents?.getURL())).then(callback); });
    session.setPermissionCheckHandler((_contents, permission, origin) => SAFE_PERMISSIONS.has(permission) || state.decisions.get(`${originOf(origin)}|${permission}`) === true);
    session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: blockedSubresource(details.url) && !pdfViewerResource(details) }));
    session.webRequest.onBeforeSendHeaders((details, callback) => callback({ requestHeaders: withClientHints(details.requestHeaders, hints(), details.url) }));
    session.on('will-download', (_event, item, contents) => {
      const entry = contents ? byContents.get(contents.id) : undefined, current = entry?.owner ?? owner;
      let directory: string;
      try { directory = current?.options.downloadsDirectory?.() ?? app.getPath('downloads'); mkdirSync(directory, { recursive: true }); }
      catch { item.cancel(); return; }
      const target = uniqueDownload(directory, item.getFilename());
      item.setSavePath(target);
      item.once('done', (_done, result) => {
        if (!entry || !current) return;
        current.update(entry.page, result === 'completed' ? { notice: `Saved “${basename(target)}” to Downloads.`, error: undefined } : { error: 'The download did not finish.' });
      });
    });
    session.protocol.handle('hermes-preview', async request => {
      try {
        const url = new URL(request.url);
        const page = [...state.pages].find(item => item.document?.host === url.host), doc = page?.document;
        if (!page || !doc || request.method !== 'GET' || url.username || url.password) return new Response('Preview unavailable', { status: 404 });
        if (url.pathname.startsWith(PREVIEW_ASSET_PATH)) return previewAsset(url.pathname);
        const gallery = doc.gallery;
        if (gallery && url.pathname === GALLERY_PATH) {
          const page = galleryPage(gallery.entries, gallery.start);
          return new Response(page.html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': page.csp } });
        }
        const item = gallery ? galleryItemPath(url.pathname) : undefined;
        if (gallery && !item) return new Response('Not found', { status: 404 });
        const name = item ? item.name : decodeURIComponent(url.pathname.slice(1));
        if (name.includes('/') || name.includes('\\') || name === '..') return new Response('Not found', { status: 404 });
        if (gallery && item) {
          const entry = gallery.entries[item.index];
          if (!entry) return new Response('Not found', { status: 404 });
          if (name === entry.name) {
            const file = await galleryItem(doc, gallery, item.index);
            if (page.document !== doc) return new Response('Preview unavailable', { status: 404 });
            try { return file ? await itemResponse(file, false, request.headers.get('range')) : unavailableResponse(); } catch { return unavailableResponse(); }
          }
        } else if (doc.file && name === doc.file.name) return await itemResponse(doc.file, false, request.headers.get('range'));
        let resource = doc.resources.get(name);
        if (!resource && doc.resolve) {
          let pending = doc.pending.get(name);
          if (!pending) {
            if (doc.resources.size + doc.pending.size >= 8) return new Response('Too many resources', { status: 413 });
            pending = doc.resolve(name); doc.pending.set(name, pending);
          }
          let result: PreviewItem | undefined;
          try { result = await pending; } finally { doc.pending.delete(name); }
          if (page.document !== doc || doc.closed) { release(result); return new Response('Preview unavailable', { status: 404 }); }
          if (result && !doc.resources.has(name)) {
            if (doc.size + memoryBytes(result) > 30 * 1024 * 1024) { release(result); return new Response('Preview too large', { status: 413 }); }
            doc.size += memoryBytes(result); doc.resources.set(name, result);
          } else if (result !== doc.resources.get(name)) release(result);
          resource = doc.resources.get(name);
        }
        return resource ? await itemResponse(resource, true, request.headers.get('range')) : new Response('Not found', { status: 404 });
      } catch { return new Response('Preview unavailable', { status: 404 }); }
    });
    return state;
  }
  /** The Session's browser, with one blank tab when it is new. */
  private ensure(id: string): SessionBrowser {
    const existing = this.browsers.get(id); if (existing) return existing;
    if (this.closed) throw new Error('Browser is closed');
    const group = new SessionBrowser(id, this.options.partitionFor?.(id) ?? browserPartition(undefined, undefined));
    this.browsers.set(id, group);
    this.addPage(group, { activate: true });
    if (this.preference.mode === 'window') this.openWindow(group);
    return group;
  }
  /** Security settings of every tab page. New tabs that a page opens get the same settings. */
  private pageWebPreferences(): Electron.WebPreferences {
    return { ...(this.options.preload ? { preload: this.options.preload } : {}), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, allowRunningInsecureContent: false, navigateOnDragDrop: false };
  }
  /**
   * Adds a tab: after `after` (else at the end). `view` adopts a page that a tab opened (it keeps its opener).
   * Undefined when the browser already has MAX_BROWSER_TABS tabs.
   */
  private addPage(group: SessionBrowser, options: { after?: Page; activate: boolean; view?: WebContentsView }): Page | undefined {
    if (this.closed || group.pages.length >= MAX_BROWSER_TABS) return undefined;
    const shared = this.sessionFor(group.partition);
    const view = options.view ?? new WebContentsView({ webPreferences: { session: shared.session, ...this.pageWebPreferences() } });
    const page: Page = { id: randomUUID().slice(0, 8), group, view, state: { open: true, url: '', title: BLANK_TITLE, loading: false, canGoBack: false, canGoForward: false }, preview: false, generation: 0, previewRequest: 0, ledger: new InputLedger(), resume: new Set(), requests: new Map() };
    const index = options.after ? group.pages.indexOf(options.after) : -1;
    if (index >= 0) group.pages.splice(index + 1, 0, page); else group.pages.push(page);
    if (options.activate || !group.active) group.active = page;
    shared.pages.add(page); group.invalidate();
    const inWindow = !!group.window && !group.window.isDestroyed(), area = inWindow ? group.slot : this.bounds;
    if (inWindow) group.window!.contentView.addChildView(view); else addPageView(this.window, view);
    // Size before hiding: a view hidden before its first size keeps a 0×0 page until it is shown,
    // so a background tab would have no layout for Hermes to read.
    view.setBounds(area && area.width > 0 && area.height > 0 ? area : { x: 0, y: 0, ...BACKGROUND_SIZE });
    view.setVisible(false);
    this.wire(page, shared);
    this.layout(this.active, this.visible); this.changed();
    return page;
  }
  private wire(page: Page, shared: SessionState): void {
    const { group, view } = page, contents = view.webContents;
    byContents.set(contents.id, { owner: this, page });
    // In a separate window, workspace shortcuts (Cmd+W closes a tab, Ctrl+Tab, ...) do not apply.
    this.shortcuts?.(contents, () => !!group.window);
    contents.on('before-input-event', (event, input) => this.windowShortcut(group, event, input));
    // Electron turns off pinch zoom; a browser tab gets Chromium's own, as in Chrome (images, PDF, pages).
    // The limit applies to the current renderer only (it waits for one), so set it again for each page.
    contents.on('dom-ready', () => { void contents.setVisualZoomLevelLimits(1, MAX_PINCH_ZOOM).catch(() => {}); });
    contents.setUserAgent(chromeUserAgent(process.platform, process.versions.chrome));
    const allowed = (value: string) => {
      if (navigable(value)) return true;
      try { const url = new URL(value); return url.protocol === 'hermes-preview:' && url.host === page.document?.host && !url.username && !url.password; } catch { return false; }
    };
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('login', (event, details, info, callback) => this.signIn(shared, () => this.host(group), event, details.url, info, callback));
    contents.on('certificate-error', (event, url, _error, certificate, callback, isMainFrame) => this.trustCertificate(shared, () => this.host(group), event, url, certificate, callback, isMainFrame));
    contents.on('will-frame-navigate', event => { if (!allowed(event.url) && !(!event.isMainFrame && event.url.startsWith(`${pdfExtension}/`))) event.preventDefault(); });
    contents.on('will-redirect', (event, url) => { if (!allowed(url)) event.preventDefault(); });
    contents.setWindowOpenHandler(({ url, disposition }) => {
      if (!allowed(url) || url === 'about:blank') return { action: 'deny' };
      // Cmd+click on a page link: the system browser, as in the app's own pages.
      if (opensInSystemBrowser(disposition)) { if (isSystemBrowserUrl(url)) void shell.openExternal(url); return { action: 'deny' }; }
      // Sign-in popups need a real window with an opener.
      if (disposition === 'new-window') return { action: 'allow', overrideBrowserWindowOptions: { parent: this.host(group), width: 520, height: 720, autoHideMenuBar: true,
        webPreferences: { ...(this.options.popupPreload ? { preload: this.options.popupPreload } : {}), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, allowRunningInsecureContent: false } } };
      // A preview's own links, and any link when the browser has no room for a tab: this tab.
      if (!navigable(url) || !this.alive(page) || group.pages.length >= MAX_BROWSER_TABS) { void this.navigate(page, url); return { action: 'deny' }; }
      // New-tab links (target=_blank, window.open without features): a new tab next to this one. It keeps its opener.
      return { action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions: { webPreferences: this.pageWebPreferences() },
        createWindow: options => {
          const adopted = new WebContentsView({ webContents: (options as { webContents?: WebContents }).webContents, webPreferences: options.webPreferences });
          const working = page.control === 'agent';
          // A new tab comes to the front when its opener is in front; Hermes follows a tab that its own click opened.
          const child = this.addPage(group, { after: page, activate: group.active === page, view: adopted });
          // Hermes keeps control of the new tab until it goes idle, so its next action lands there.
          if (child && working) { group.agent = child; this.setControl(child, 'agent'); this.release(child); }
          return adopted.webContents;
        } };
    });
    contents.on('did-create-window', child => {
      child.webContents.setUserAgent(chromeUserAgent(process.platform, process.versions.chrome));
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      child.webContents.on('will-attach-webview', event => event.preventDefault());
      child.webContents.on('login', (event, details, info, callback) => this.signIn(shared, () => child, event, details.url, info, callback));
      child.webContents.on('certificate-error', (event, url, _error, certificate, callback, isMainFrame) => this.trustCertificate(shared, () => child, event, url, certificate, callback, isMainFrame));
      child.webContents.on('will-frame-navigate', event => { if (!navigable(event.url) && event.isMainFrame) event.preventDefault(); });
    });
    // Any real press or key from the user while Hermes works on the page is a takeover.
    contents.on('before-input-event', (_event, input) => { if (input.type === 'keyDown' && !page.ledger.consume('key')) this.userInput(page); });
    (contents as unknown as NodeJS.EventEmitter).on('before-mouse-event', (_event: unknown, mouse: { type: string; x: number; y: number }) => {
      if (mouse.type === 'mouseDown' && !page.ledger.consume('mouse', mouse.x, mouse.y)) this.userInput(page);
    });
    const navigation = () => this.update(page, { url: /^https?:/.test(contents.getURL()) ? contents.getURL() : '', canGoBack: contents.navigationHistory.canGoBack(), canGoForward: contents.navigationHistory.canGoForward() });
    contents.on('did-start-loading', () => this.update(page, { loading: true, error: undefined, notice: undefined }));
    contents.on('did-stop-loading', () => { this.update(page, { loading: false }); navigation(); });
    contents.on('did-navigate', navigation); contents.on('did-navigate-in-page', navigation);
    contents.on('page-title-updated', (_event, title) => this.update(page, { title: title.slice(0, 200) || BLANK_TITLE }));
    contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => { if (isMainFrame && code !== -3) this.update(page, { loading: false, error: failure(code) }); });
    contents.on('render-process-gone', () => { this.failRequests(page, 'The page stopped.'); this.update(page, { loading: false, error: 'The browser stopped. Reload to open this page again.' }); });
  }
  private select(group: SessionBrowser, page: Page): void {
    if (group.active === page || !group.pages.includes(page)) return;
    group.active = page; group.invalidate();
    this.layout(this.active, this.visible); this.changed();
  }
  /** A tab for a link from the conversation: the front tab when it is blank, else a new tab after it. */
  private freshPage(group: SessionBrowser): Page | undefined {
    if (isBlank(group.active)) return group.active;
    const page = this.addPage(group, { after: group.active, activate: true });
    if (!page) this.update(group.active, { notice: undefined, error: TAB_LIMIT_TEXT });
    return page;
  }
  /** Tab strip actions: new tab, show a tab, close a tab, next / previous tab. */
  tab(id: string, action: BrowserTabAction, tabId?: string): void {
    const group = this.browsers.get(id); if (!group) return;
    if (action === 'new') {
      const page = this.addPage(group, { activate: true });
      if (!page) { this.update(group.active, { notice: undefined, error: TAB_LIMIT_TEXT }); return; }
      this.reveal(id); void this.navigate(page, 'about:blank'); return;
    }
    if (action === 'next' || action === 'previous') {
      const index = group.pages.indexOf(group.active), step = action === 'next' ? 1 : -1;
      this.select(group, group.pages[(index + step + group.pages.length) % group.pages.length]); return;
    }
    const page = group.pages.find(item => item.id === tabId);
    if (!page) throw new Error('Browser tab unavailable');
    if (action === 'select') this.select(group, page);
    else if (action === 'close') this.removePage(page);
  }
  startPreview(id: string): { current: () => boolean; failed: () => void } {
    const group = this.ensure(id);
    // Previews share one tab: the tab that shows a preview, else a blank or new tab.
    const page = group.pages.find(item => item.preview) ?? this.freshPage(group);
    if (!page) return { current: () => false, failed: () => {} };
    page.preview = true; this.select(group, page);
    const request = ++page.previewRequest;
    const current = () => this.alive(page) && page.preview && page.previewRequest === request;
    this.update(page, { loading: true, title: 'Loading attachment…', error: undefined });
    return { current, failed: () => { if (current()) this.update(page, { loading: false, error: 'The attachment could not be previewed. Try Save or Open externally.' }); } };
  }
  /** The tab for a preview: the one startPreview chose. */
  private previewPage(id: string): Page {
    const group = this.ensure(id), page = group.pages.find(item => item.preview) ?? this.freshPage(group);
    if (!page) throw new Error(TAB_LIMIT_TEXT);
    page.preview = true; this.select(group, page); return page;
  }
  /**
   * Opens an address. Without `newTab` (the address field, Hermes), in the front tab.
   * With `newTab` (links from the conversation), in a new tab, or in the front tab when it is blank.
   */
  async open(id: string, url?: string, options: { newTab?: boolean } = {}): Promise<void> {
    if (url !== undefined) browserUrl(url);
    const existed = this.browsers.has(id), group = this.ensure(id);
    this.reveal(id);
    if (url === undefined) { if (!existed) await this.navigate(group.active, 'about:blank'); return; }
    const page = options.newTab ? this.freshPage(group) : group.active;
    if (page) await this.navigate(page, browserUrl(url));
  }
  private async navigate(page: Page, url: string, retainPreview = false): Promise<void> {
    if (!this.alive(page)) return;
    if (!retainPreview) { page.previewRequest++; page.preview = false; }
    const generation = ++page.generation;
    this.update(page, { error: undefined, title: url === 'about:blank' ? BLANK_TITLE : page.state.title });
    try { await page.view.webContents.loadURL(url); }
    catch (error) {
      // Chromium hands a video or audio URL to its own player and drops the first navigation stream, so loadURL
      // rejects (ERR_FAILED) although the page committed and plays. A committed page reports real failures through
      // did-fail-load; only a load that never committed is a failure here.
      if (!this.alive(page) || page.generation !== generation || page.view.webContents.getURL() === url) return;
      this.update(page, { loading: false, error: failure((error as { errno?: number }).errno) });
    }
  }
  /** One file. A streamed item belongs to the preview from here on: closing or replacing the preview disposes it. */
  async document(id: string, file: PreviewItem, resolve?: (name: string) => Promise<PreviewItem | undefined>): Promise<void> {
    try { if ('bytes' in file) previewResponse(file); /* Validate before allocating the browser. */ } catch (error) { release(file); throw error; }
    if (this.closed) { release(file); throw new Error('Browser is closed'); }
    let page: Page;
    try { page = this.previewPage(id); } catch (error) { release(file); throw error; }
    closePreview(page.document);
    page.document = { host: randomUUID(), file, resolve, resources: new Map(), pending: new Map(), size: memoryBytes(file) };
    this.update(page, { title: file.name, url: '', error: undefined });
    await this.navigate(page, `hermes-preview://${page.document.host}/${encodeURIComponent(file.name)}`, true);
  }
  /** Several attachments side by side; `load` downloads one when its slide comes near. */
  async gallery(id: string, entries: readonly GalleryEntry[], start: number, load: (index: number) => Promise<PreviewItem | undefined>, resolve?: (name: string) => Promise<PreviewItem | undefined>): Promise<void> {
    if (!entries.length || !entries[start]) throw new Error('Nothing to preview.');
    const page = this.previewPage(id);
    closePreview(page.document);
    page.document = { host: randomUUID(), gallery: { entries: [...entries], start, load, cache: new Map(), pending: new Map(), bytes: 0 }, resolve, resources: new Map(), pending: new Map(), size: 0 };
    this.update(page, { title: entries[start].name, url: '', error: undefined });
    await this.navigate(page, `hermes-preview://${page.document.host}${GALLERY_PATH}`, true);
  }
  /** Toolbar actions on the front tab. `close` closes the whole browser with all its tabs. */
  action(id: string, action: 'back' | 'forward' | 'reload' | 'stop' | 'close'): void {
    const group = this.browsers.get(id); if (!group) return;
    if (action === 'close') { this.remove(id); this.changed(); return; }
    const page = group.active, contents = page.view.webContents;
    page.previewRequest++;
    if (action === 'reload') contents.reload();
    if (action === 'stop') { contents.stop(); this.update(page, { loading: false }); }
    if (action === 'back' && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
    if (action === 'forward' && contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
  }
  setBounds(bounds: Bounds): void {
    const [width, height] = this.window.getContentSize();
    for (const key of ['x', 'y', 'width', 'height'] as const) if (!Number.isFinite(bounds[key]) || bounds[key] < 0) throw new Error('Invalid browser bounds');
    const x = Math.min(width, Math.round(bounds.x)), y = Math.min(height, Math.round(bounds.y));
    this.bounds = { x, y, width: Math.min(width - x, Math.round(bounds.width)), height: Math.min(height - y, Math.round(bounds.height)), visible: bounds.visible === true };
    this.layout(this.active, this.visible);
  }
  layout(active: string | undefined, visible: boolean): void {
    this.active = active; this.visible = visible;
    const usable = this.bounds.width > 0 && this.bounds.height > 0;
    for (const [id, group] of this.browsers) {
      const shown = id === active && visible && this.bounds.visible && usable;
      for (const page of group.pages) {
        const front = page === group.active;
        if (group.window && !group.window.isDestroyed()) {
          // A separate window shows its front tab whenever the window is open; Agent work keeps a real size before the slot is known.
          const slot = group.slot && group.slot.width > 0 && group.slot.height > 0 ? group.slot : undefined;
          page.view.setBounds(slot ?? { x: 0, y: 0, ...BACKGROUND_SIZE }); page.view.setVisible(!!slot && front); this.audible(page, true);
          continue;
        }
        const show = shown && front;
        // A page Hermes works on in the background keeps a real size, so layout and screenshots stay meaningful.
        page.view.setBounds(show || usable || !page.control ? this.bounds : { x: 0, y: 0, ...BACKGROUND_SIZE });
        // Tabs behind the front tab keep playing sound while their browser shows, as in other browsers.
        page.view.setVisible(show); this.audible(page, shown);
      }
    }
  }
  /**
   * A browser that goes out of view (another Session in front, the browser closed in the sidebar) pauses its video
   * and audio and is muted. A video in Picture in Picture keeps playing with sound, and so does the rest of its page.
   * Back in view the page is unmuted; paused media stays paused until the user plays it.
   */
  private audible(page: Page, on: boolean): void {
    if (page.audible === on) return;
    page.audible = on;
    const contents = page.view.webContents;
    if (on) { contents.setAudioMuted(false); return; }
    const frames = () => { try { return contents.isDestroyed() ? [] : contents.mainFrame?.framesInSubtree ?? []; } catch { return []; } };
    void Promise.all(frames().map(frame => frame.executeJavaScript(PICTURE_IN_PICTURE).catch(() => false))).then(found => {
      if (page.audible !== false || contents.isDestroyed() || found.some(Boolean)) return;
      contents.setAudioMuted(true);
      for (const frame of frames()) void frame.executeJavaScript(PAUSE_MEDIA).catch(() => {});
    });
  }
  /** Closes one tab. The last tab closes the browser. */
  private removePage(page: Page): void {
    const group = page.group;
    if (!this.alive(page)) return;
    if (group.pages.length === 1) { this.remove(group.id); this.changed(); return; }
    const index = group.pages.indexOf(page);
    group.pages.splice(index, 1);
    if (group.active === page) group.active = group.pages[Math.min(index, group.pages.length - 1)];
    if (group.agent === page) group.agent = undefined;
    this.disposePage(page); group.invalidate();
    this.layout(this.active, this.visible); this.changed();
  }
  private disposePage(page: Page): void {
    const group = page.group;
    closePreview(page.document); page.document = undefined; sessions.get(group.partition)?.pages.delete(page);
    this.endControl(page); this.failRequests(page, 'The browser closed.');
    if (group.window && !group.window.isDestroyed()) group.window.contentView.removeChildView(page.view);
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(page.view);
    if (!page.view.webContents.isDestroyed()) {
      byContents.delete(page.view.webContents.id);
      // Logins persist per Project: closing a page never clears the partition.
      page.view.webContents.close({ waitForBeforeUnload: false });
    }
  }
  /** Closes a Session's browser with all its tabs. */
  remove(id: string): void {
    const group = this.browsers.get(id); if (!group) return;
    this.browsers.delete(id);
    const pages = [...group.pages];
    for (const page of pages) this.disposePage(page);
    this.closeWindow(group, false);
  }
  dispose(): void { this.closed = true; if (this.saveTimer) this.savePreference(); for (const id of [...this.browsers.keys()]) this.remove(id); if (owner === this) owner = undefined; }

  // -- Agent control ("your browser") ---------------------------------------------------------

  /** Stop / Let Hermes continue / Done, from the toolbar buttons of the front tab. */
  control(id: string, action: 'stop' | 'resume' | 'done'): void {
    const pane = this.browsers.get(id)?.active; if (!pane) return;
    if (action === 'stop' && pane.control === 'agent') this.userInput(pane);
    else if (action === 'resume' && pane.control === 'user') { this.setControl(pane, undefined); for (const resume of [...pane.resume]) resume(); }
    else if (action === 'done' && pane.control === 'waiting') pane.handoff?.();
  }
  private setControl(pane: Page, control: BrowserControlState | undefined, message?: string): void {
    pane.control = control;
    if (control !== 'agent' && pane.idle) { clearTimeout(pane.idle); pane.idle = undefined; }
    if (!pane.view.webContents.isDestroyed()) pane.view.webContents.setBackgroundThrottling(!control);
    this.update(pane, { control, controlMessage: control === 'waiting' ? message || CONTROL_TEXT.waitingDefault : control ? CONTROL_TEXT[control] : undefined });
    this.layout(this.active, this.visible);
  }
  private userInput(pane: Page): void {
    if (pane.control !== 'agent') return;
    pane.action?.abort();
    this.setControl(pane, 'user');
  }
  private endControl(pane: Page): void {
    pane.action?.abort(); pane.handoff?.();
    for (const resume of [...pane.resume]) resume();
    if (pane.idle) clearTimeout(pane.idle);
  }
  private failRequests(pane: Page, message: string): void {
    for (const [key, request] of pane.requests) { clearTimeout(request.timer); request.reject(new BrowserControlError('not_ready', message)); pane.requests.delete(key); }
  }
  private request<T>(pane: Page, op: string, args: Record<string, unknown> = {}, timeout = 8000): Promise<T> {
    const contents = pane.view.webContents;
    if (contents.isDestroyed()) return Promise.reject(new BrowserControlError('not_ready', 'The browser closed.'));
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { pane.requests.delete(id); reject(new BrowserControlError('not_ready', 'The page did not answer. It may still be loading.')); }, timeout);
      pane.requests.set(id, { resolve: value => resolve(value as T), reject, timer });
      contents.send('hermes-browser:request', { id, op, args });
    });
  }
  private async wait(pane: Page, signal: AbortSignal, register: (done: () => void) => () => void, timeout: number): Promise<boolean> {
    return new Promise<boolean>(resolve => {
      let finished = false;
      const finish = (value: boolean) => { if (finished) return; finished = true; clearTimeout(timer); signal.removeEventListener('abort', abort); unregister(); resolve(value); };
      const abort = () => finish(false), timer = setTimeout(() => finish(false), timeout);
      const unregister = register(() => finish(true));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
  }
  private async claim(pane: Page, signal: AbortSignal): Promise<void> {
    if (pane.control === 'waiting') throw new BrowserControlError('user_control', 'The user is finishing something on this page.');
    if (pane.control === 'user') {
      const resumed = await this.wait(pane, signal, done => { pane.resume.add(done); return () => pane.resume.delete(done); }, TAKEOVER_WAIT_MS);
      if (signal.aborted) throw new BrowserControlError('cancelled', 'Stopped.');
      if (!resumed || pane.control) throw new BrowserControlError('user_control', 'The user is using the browser.');
    }
    if (pane.idle) { clearTimeout(pane.idle); pane.idle = undefined; }
    if (pane.control !== 'agent') this.setControl(pane, 'agent');
  }
  private release(pane: Page): void {
    if (pane.control !== 'agent') return;
    if (pane.idle) clearTimeout(pane.idle);
    pane.idle = setTimeout(() => { pane.idle = undefined; if (pane.control === 'agent' && this.alive(pane)) this.setControl(pane, undefined); }, AGENT_IDLE_MS);
  }
  private checkpoint(pane: Page, signal: AbortSignal): void {
    if (signal.aborted) throw new BrowserControlError(pane.control === 'user' ? 'user_control' : 'cancelled', 'Stopped.');
    if (pane.control !== 'agent') throw new BrowserControlError('user_control', 'The user took over the browser.');
  }
  private click(pane: Page, x: number, y: number): void {
    const contents = pane.view.webContents;
    pane.ledger.note('mouse', x, y);
    contents.sendInputEvent({ type: 'mouseMove', x, y });
    contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }
  private key(pane: Page, code: string, char?: string): void {
    const contents = pane.view.webContents;
    pane.ledger.note('key');
    contents.sendInputEvent({ type: 'keyDown', keyCode: code });
    if (char) contents.sendInputEvent({ type: 'char', keyCode: char });
    contents.sendInputEvent({ type: 'keyUp', keyCode: code });
  }
  /** Waits for a navigation that the last input may have started, then for it to finish. */
  private async settle(pane: Page, signal: AbortSignal, window = 600, maximum = 15_000): Promise<void> {
    const contents = pane.view.webContents, start = Date.now();
    while (Date.now() - start < maximum && !signal.aborted && !contents.isDestroyed()) {
      if (!contents.isLoading() && Date.now() - start >= window) break;
      await sleep(100);
    }
    await sleep(150);
  }
  private pageInfo(pane: Page): { url: string; title: string } {
    const contents = pane.view.webContents;
    return { url: contents.isDestroyed() ? '' : contents.getURL(), title: contents.isDestroyed() ? '' : contents.getTitle() };
  }

  /**
   * Executes one Agent action on the Session's browser with native input only.
   * Hermes works on the front tab. While it holds control, it stays on its tab, also when the user shows another tab.
   */
  async command(id: string, action: BrowserAction, args: Readonly<Record<string, unknown>>, signal: AbortSignal, timeoutMs: number): Promise<Record<string, unknown>> {
    const group = this.ensure(id), held = group.agent;
    const pane = held && held.control && this.alive(held) ? held : group.active;
    group.agent = pane;
    await this.claim(pane, signal);
    const local = new AbortController(), abort = () => local.abort();
    signal.addEventListener('abort', abort, { once: true }); pane.action = local;
    const stop = local.signal;
    try {
      if (action === 'handoff') return await this.handoff(pane, String(args.message ?? ''), stop, timeoutMs);
      const result = await this.perform(pane, action, args, stop);
      this.checkpoint(pane, stop);
      return result;
    } finally {
      signal.removeEventListener('abort', abort);
      if (pane.action === local) pane.action = undefined;
      if (signal.aborted && pane.control === 'agent') this.setControl(pane, undefined);
      this.release(pane);
    }
  }
  private async perform(pane: Page, action: BrowserAction, args: Readonly<Record<string, unknown>>, stop: AbortSignal): Promise<Record<string, unknown>> {
    const contents = pane.view.webContents;
    switch (action) {
      case 'navigate': {
        let url: string;
        try { url = browserUrl(String(args.url ?? '')); } catch { throw new BrowserControlError('invalid', 'Use an HTTP or HTTPS address.'); }
        await this.navigate(pane, url); this.checkpoint(pane, stop);
        await this.settle(pane, stop, 0);
        return { ...this.pageInfo(pane), loading: contents.isLoading(), ...(pane.state.error ? { error: pane.state.error } : {}) };
      }
      case 'snapshot': return await this.request<Record<string, unknown>>(pane, 'snapshot');
      case 'click': {
        const target = await this.request<{ x: number; y: number; covered: boolean; coveredBy?: string; role: string; label: string }>(pane, 'locate', { ref: args.ref });
        this.checkpoint(pane, stop);
        if (target.covered) throw new BrowserControlError('covered', `Another element (${target.coveredBy ?? 'an overlay'}) covers it. Close that first or click it instead.`);
        await sleep(80); this.click(pane, target.x, target.y);
        const before = contents.getURL();
        await this.settle(pane, stop);
        // The click opened a new tab: Hermes continues there.
        const opened = pane.group.agent !== pane && pane.group.agent && this.alive(pane.group.agent) ? pane.group.agent : undefined;
        if (opened) { await this.settle(opened, stop, 0); return { clicked: `${target.role} "${target.label}"`, ...this.pageInfo(opened), navigated: false, new_tab: true, tabs: pane.group.pages.length }; }
        return { clicked: `${target.role} "${target.label}"`, ...this.pageInfo(pane), navigated: contents.getURL() !== before };
      }
      case 'type': {
        const text = String(args.text ?? '');
        const target = await this.request<{ x: number; y: number; covered: boolean; coveredBy?: string; editable: boolean }>(pane, 'locate', { ref: args.ref });
        if (!target.editable) throw new BrowserControlError('not_editable', 'That element is not a text field.');
        if (target.covered) throw new BrowserControlError('covered', `Another element (${target.coveredBy ?? 'an overlay'}) covers the field. Close that first.`);
        this.checkpoint(pane, stop);
        let state = await this.request<{ focused: boolean }>(pane, 'value', { ref: args.ref });
        for (let attempt = 0; !state.focused && attempt < 2; attempt++) {
          this.click(pane, target.x, target.y); await sleep(150); this.checkpoint(pane, stop);
          state = await this.request<{ focused: boolean }>(pane, 'value', { ref: args.ref });
        }
        if (!state.focused) throw new BrowserControlError('not_focused', 'The field did not accept focus. Take a new snapshot.');
        await this.request(pane, 'select', { ref: args.ref }).catch(() => undefined);
        if (text) await contents.insertText(text); else this.key(pane, 'Backspace');
        this.checkpoint(pane, stop);
        const typed = await this.request<{ length: number; preview: string; password: boolean }>(pane, 'value', { ref: args.ref });
        if (args.submit === true) { await sleep(60); this.key(pane, 'Enter', '\r'); await this.settle(pane, stop); }
        return { typed: true, length: typed.length, ...(typed.password ? {} : { value: typed.preview }), submitted: args.submit === true, ...this.pageInfo(pane) };
      }
      case 'press': {
        const key = keyFor(String(args.key ?? ''));
        if (!key) throw new BrowserControlError('invalid', 'Use Enter, Escape, Tab, Backspace, Delete, an arrow key, PageUp, PageDown, Home, End or Space.');
        this.key(pane, key.code, key.char); await this.settle(pane, stop, 300);
        return { pressed: key.code, ...this.pageInfo(pane) };
      }
      case 'scroll': {
        const before = await this.request<{ scrollY: number; viewportHeight: number; viewportWidth: number }>(pane, 'scroll');
        const down = args.direction !== 'up', x = Math.round(before.viewportWidth / 2), y = Math.round(before.viewportHeight / 2);
        contents.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: (down ? -1 : 1) * Math.round(before.viewportHeight * 0.85) });
        await sleep(700); this.checkpoint(pane, stop);
        let after = await this.request<{ scrollY: number; scrollHeight: number; viewportHeight: number }>(pane, 'scroll');
        if (after.scrollY === before.scrollY) { this.key(pane, down ? 'PageDown' : 'PageUp'); await sleep(500); after = await this.request(pane, 'scroll'); }
        return { ...after, moved: after.scrollY !== before.scrollY, atEnd: down ? after.scrollY + after.viewportHeight >= after.scrollHeight - 2 : after.scrollY <= 0 };
      }
      case 'back': {
        if (!contents.navigationHistory.canGoBack()) throw new BrowserControlError('no_history', 'There is no previous page.');
        contents.navigationHistory.goBack(); await this.settle(pane, stop, 0);
        return this.pageInfo(pane);
      }
      case 'screenshot': {
        this.layout(this.active, this.visible);
        let image = await contents.capturePage();
        if (image.isEmpty()) throw new BrowserControlError('not_ready', 'The page is not drawn yet. Try again in a moment.');
        const size = image.getSize();
        if (size.width > 1280) image = image.resize({ width: 1280, quality: 'good' });
        const final = image.getSize();
        return { jpeg_base64: image.toJPEG(72).toString('base64'), width: final.width, height: final.height, ...this.pageInfo(pane) };
      }
      default: throw new BrowserControlError('invalid', 'Unsupported browser action.');
    }
  }
  private async handoff(pane: Page, message: string, stop: AbortSignal, timeoutMs: number): Promise<Record<string, unknown>> {
    this.setControl(pane, 'waiting', message.slice(0, 300));
    // The user must see the page Hermes hands over.
    this.select(pane.group, pane);
    const attention = this.host(pane.group);
    if (!attention.isDestroyed() && !attention.isFocused()) { attention.flashFrame(true); app.dock?.bounce('informational'); }
    try {
      const done = await this.wait(pane, stop, finish => { pane.handoff = finish; return () => { if (pane.handoff === finish) pane.handoff = undefined; }; }, Math.max(1000, timeoutMs - 2000));
      if (stop.aborted) throw new BrowserControlError('cancelled', 'Stopped.');
      if (!done) throw new BrowserControlError('handoff_timeout', 'The user has not finished yet. Ask in chat whether they still need time.');
      return { done: true, ...this.pageInfo(pane) };
    } finally {
      if (!attention.isDestroyed()) attention.flashFrame(false);
      if (pane.control === 'waiting') this.setControl(pane, undefined);
    }
  }
}
