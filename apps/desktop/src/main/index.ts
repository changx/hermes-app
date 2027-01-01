import { app, autoUpdater, BrowserWindow, clipboard, dialog, ipcMain, Menu, MessageChannelMain, nativeImage, net, Notification, powerMonitor, protocol, screen, shell } from "electron";
import { updateDraftPresence } from './draft-presence';
import { DesktopBrowserSidebar, browserPartition, type BrowserTabAction } from './browser-sidebar';
import { DesktopBrowserControl } from './browser-control';
import { MacDriver } from './mac-control';
import { claudeConfigPath, McpHost, type McpConfirmation, type McpConfirmRequest } from './mcp-host';
import { McpConfigError } from '../shared/mcp-config';
import type { DesktopMcpResult } from '../shared/desktop-api';
import { BrowserControlError, MAC_ACTION, MCP_ACTION } from '../shared/browser-control';
import { hostname } from 'node:os';
import { localPreview } from './local-preview';
import { clearMediaCache, MediaFile, mediaCacheFolder } from './media-file';
import { StreamedPreview } from './streamed-preview';
/** A preview that nobody shows any more: stop its media download and delete the cache file. */
const discardPreview = (file: unknown): undefined => { if (file instanceof MediaFile || file instanceof StreamedPreview) file.dispose(); return undefined; };
import { browserUrl } from '../shared/browser-policy';
import { parseSessionLink } from "../../../../packages/client/src/sessionLinks";
import { validateLabels, labelTimestamp } from '../../../../packages/client/src/sessionLabels';
import { groupChoices } from '../../../../packages/client/src/connectionGroups';
import { join } from "node:path";
import type { ChannelInput, PairingRequest, SendMessageInput, StartThreadInput, ThreadInput } from "../shared/desktop-api";
import { DesktopConnections } from "./connections";
import { attachmentInputs } from '../shared/attachment-input';
import { DesktopTabManager } from './tab-manager';
import { contextMenuItems, menuPosition } from './context-menu';
import { pageMenuEntries, searchText, webSearchUrl, type PageMenuAction } from './page-menu';
import { DesktopSettingsWindow } from './settings-window';
import { DesktopAppIcon } from './app-icon';
import { SessionCardWindow, sessionCardRequest } from './session-card-window';
import { SidebarFloat, sidebarCommand, sidebarFloatState } from './sidebar-float';
import { askHttpAuth } from './http-auth-window';
import type { DesktopSnapshot } from "../shared/desktop-api";
import { snapshotDelta } from "../shared/snapshot-delta";
import { isAllowedExternalUrl, isSameDocumentNavigation, isSystemBrowserUrl, opensInSystemBrowser } from "./security";
import { installHttpKeepAlive } from "./transport";
import { allowUnloadDuringQuit, closeWindows, runShutdown, type ShutdownRecord } from "./shutdown";
import { socketsClosed } from "./socket-registry";
import { newVaultItem, vaultAnswer, vaultItemChange } from "./vault-ipc";
import { envKeyName, envKeyValue } from "./env-keys-ipc";
import { profileFileContent, profileFileKind, profileFileVersion } from "./profile-files-ipc";
import { relayRemoteScreen } from "./remote-screen";
import { RemoteScreenWindows } from "./remote-screen-window";
import { DesktopUpdater, UPDATE_FEED_BASE } from "./updater";
import { SessionNotices, showsNotice } from "./session-notifications";
import { ACTIVE_IDLE_SECONDS, PRESENCE_CHECK_SECONDS, PresenceReporter } from "./presence";
import { downloadPercent, updateCheckDialog, updateMenuItem, updateNotice, updateReadyVersion } from "./app-menu";
import { downloadUpdate, fetchFeed, stageWithSquirrel, type FetchLike } from "./update-io";
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";

installHttpKeepAlive();

const SNAPSHOT_EVENT = "desktop:snapshot";
let mainWindow: BrowserWindow | null = null;
let publishedSnapshot: DesktopSnapshot | undefined;
let tabs: DesktopTabManager | undefined;
// Session notification state (docs/desktop-notifications.md); declared before the first publish can schedule a read.
const sessionNotices = new SessionNotices(Date.now() / 1000);
/** Shown notifications by key: an unreferenced notification can be collected and lose its click handler. */
const shownSessionNotices = new Map<string, Notification>();
let sessionNoticeTimer: ReturnType<typeof setTimeout> | undefined;
/** Floating sidebar over the Session pages while the main window's sidebar is collapsed (docs/desktop-sidebar-float.md). */
let sidebarFloat: SidebarFloat | undefined;
let browser: DesktopBrowserSidebar | undefined;
let browserControl: DesktopBrowserControl | undefined;
// One Cua Driver session for the app run: window snapshots must survive between Agent actions.
const macDriver = new MacDriver({ encodeImage: png => encodeJpeg(png) });
const encodeJpeg = (bytes: Buffer) => {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) return undefined;
  const { width, height } = image.getSize();
  return { jpegBase64: image.toJPEG(80).toString('base64'), width, height };
};
// Approval for MCP servers set to "ask". The plugin allows 5 minutes for the answer.
const MCP_CONFIRM_MS = 290_000;
const confirmMcp = async ({ server, tool, summary, signal }: McpConfirmRequest): Promise<McpConfirmation> => {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), MCP_CONFIRM_MS);
  const bounce = app.dock?.bounce('critical');
  try {
    const options: Electron.MessageBoxOptions = {
      type: 'question', buttons: ['Allow', 'Deny'], defaultId: 1, cancelId: 1, noLink: true, title: 'Hermes',
      message: `Allow Hermes to use ${tool} from ${server}?`,
      detail: `Hermes wants to run this tool on this computer with:\n${summary}`,
      checkboxLabel: `Allow all ${server} tools until Hermes quits`,
      signal: AbortSignal.any([signal, timeout.signal]),
    };
    const parent = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized() ? mainWindow : undefined;
    const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    if (timeout.signal.aborted) return 'timeout';
    if (signal.aborted || answer.response !== 0) return 'deny';
    return answer.checkboxChecked ? 'allow-all' : 'allow';
  } finally { clearTimeout(timer); if (bounce !== undefined) app.dock?.cancelBounce(bounce); }
};
// MCP servers configured on this computer, run for the Agent (docs/desktop-mcp-host.md).
const mcpHost = new McpHost({
  file: join(app.getPath('userData'), 'mcp.json'), claudeFile: claudeConfigPath(),
  confirm: confirmMcp, encodeImage: encodeJpeg, onServersChanged: () => browserControl?.sync(),
});
const mcpResult = (change: () => DesktopMcpResult): DesktopMcpResult => {
  try { return change(); } catch (error) {
    return { ok: false, error: error instanceof McpConfigError ? error.message : 'The configuration could not be saved. Try again.' };
  }
};
protocol.registerSchemesAsPrivileged([{ scheme: 'hermes-preview', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const secureSettings = (contents: Electron.WebContents): void => {
  contents.session.setPermissionCheckHandler(() => false);
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => { if (!isSameDocumentNavigation(contents.getURL(), url)) event.preventDefault(); });
  contents.on('will-redirect', event => event.preventDefault());
};
const settingsWindow = new DesktopSettingsWindow(__dirname, () => service.snapshot(), secureSettings);
// Dock icon chosen in Settings (this computer only). Images are packaged with the renderer thumbnails.
const appIcon = new DesktopAppIcon<Electron.NativeImage>(join(app.getPath('userData'), 'app-icon.json'), join(__dirname, '../renderer/app-icons'),
  { fromBuffer: buffer => nativeImage.createFromBuffer(buffer) }, app.dock);
// Sidebar Session card: a native popup right of the sidebar. It has no IPC of its own.
const sessionCard = new SessionCardWindow(() => mainWindow, __dirname, secureSettings);
// Remote browser: one separate window per connection with a remote screen (docs/remote-screen.md).
const remoteScreens = new RemoteScreenWindows(__dirname, { snapshot: (...args) => service.snapshot(...args), hasConnection: key => service.hasConnection(key), remoteScreenName: key => service.remoteScreenName(key) }, secureSettings);

const service = new DesktopConnections((snapshot) => {
  scheduleSessionNotices();
  settingsWindow.publish();
  remoteScreens.publish();
  browserControl?.sync();
  if (tabs) { tabs.sync(snapshot); return; }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(SNAPSHOT_EVENT, publishedSnapshot ? snapshotDelta(publishedSnapshot,snapshot) : snapshot);
    publishedSnapshot = snapshot;
  }
});

/** Opens a web link in a new tab of the browser panel of the sender's tab (or of the active tab), else in the system browser. */
const openWebLink = (contents: Electron.WebContents, url: string, disposition = 'foreground-tab') => {
  // Cmd+click: the system browser.
  if (opensInSystemBrowser(disposition)) { if (isSystemBrowserUrl(url)) void shell.openExternal(url); return; }
  try { if (!/^https?:/i.test(url)) return; const validated = browserUrl(url), tab = tabs?.browserOwner(contents) ?? (tabs?.activeTabId ? tabs.tabs.get(tabs.activeTabId) : undefined);
    if (tab) void browser?.open(tab.id, validated, { newTab: true }); else if (isAllowedExternalUrl(url)) void shell.openExternal(url);
  } catch { /* Reject unsupported schemes and embedded credentials. */ }
};
/** The right-click menu of the main window and the tab pages: copy, web search, find in page, Hermes search. */
const attachPageMenu = (contents: Electron.WebContents): void => {
  contents.on('context-menu', (_event, params) => {
    const owner = mainWindow, manager = tabs;
    if (!owner || owner.isDestroyed() || !manager || contents.isDestroyed()) return;
    const entries = pageMenuEntries(params, !!manager.findTarget(contents));
    const run = (action: PageMenuAction) => {
      if (contents.isDestroyed() || manager !== tabs) return;
      // Edit commands act on the focused page; the right-click target may not have the focus yet.
      if (['cut', 'copy', 'paste', 'select-all'].includes(action)) contents.focus();
      if (action === 'cut') contents.cut(); else if (action === 'copy') contents.copy(); else if (action === 'paste') contents.paste();
      else if (action === 'select-all') contents.selectAll(); else if (action === 'copy-link') clipboard.writeText(params.linkURL);
      else if (action === 'search-web') { const url = webSearchUrl(params.selectionText); if (url) openWebLink(contents, url); }
      else if (action === 'find') manager.find(contents, 'open', searchText(params.selectionText) || undefined);
      else manager.openSearch('all', searchText(params.selectionText) || undefined);
    };
    // The accelerators are shown only; tab-manager.ts and the pages handle the keys.
    Menu.buildFromTemplate(entries.map(entry => 'separator' in entry ? { type: 'separator' as const }
      : { label: entry.label, enabled: entry.enabled !== false, accelerator: entry.accelerator, registerAccelerator: false, click: () => run(entry.action) })).popup({ window: owner });
  });
};
const trustedSender = (event: Electron.IpcMainInvokeEvent): void => {
  if (event.senderFrame !== event.sender.mainFrame) throw new Error("Untrusted desktop request");
  // Reached only through the Settings channel allowlist in registerDesktopApi.
  if (settingsWindow.owns(event.sender)) { if (event.senderFrame?.url !== event.sender.getURL()) throw new Error("Untrusted desktop request"); return; }
  // A separate browser window's toolbar; reached only through BROWSER_WINDOW_CHANNELS.
  if (browser?.ownsWindow(event.sender)) { if (event.senderFrame?.url !== event.sender.getURL()) throw new Error("Untrusted desktop request"); return; }
  // A Remote browser window; reached only through REMOTE_SCREEN_CHANNELS.
  if (remoteScreens.owns(event.sender)) { if (event.senderFrame?.url !== event.sender.getURL()) throw new Error("Untrusted desktop request"); return; }
  if (!mainWindow) throw new Error("Untrusted desktop request");
  if (tabs) { tabs.authorize(event.sender, event.senderFrame?.url); return; }
  if (event.sender !== mainWindow.webContents || event.senderFrame?.url !== mainWindow.webContents.getURL()) throw new Error('Untrusted desktop request');
};
/** The main window, or a separate browser window acting on its own Session's page. */
const browserSender = (event: Electron.IpcMainInvokeEvent): void => { trustedSender(event); if (event.sender !== mainWindow?.webContents && !browser?.ownsWindow(event.sender)) throw new Error('Browser action required'); };
/** The main window's page, or the floating sidebar's page, which acts for it. */
const isShell = (contents: Electron.WebContents): boolean => contents === mainWindow?.webContents || !!sidebarFloat?.owns(contents);
const shellSender = (event: Electron.IpcMainInvokeEvent): void => { trustedSender(event); if (!isShell(event.sender)) throw new Error('Shell action required'); };
const settingsSender = (event: Electron.IpcMainInvokeEvent): void => { trustedSender(event); if (!settingsWindow.owns(event.sender) && event.sender !== mainWindow?.webContents) throw new Error('Settings action required'); };
const target = (event: Electron.IpcMainInvokeEvent): string => { trustedSender(event); if (!tabs) throw new Error('Window unavailable'); return tabs.target(event.sender); };

const text = (value: unknown, maximum: number): string => {
  if (typeof value !== "string" || value.length > maximum) throw new Error("Invalid desktop request");
  return value;
};
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid desktop request");
  return value as Record<string, unknown>;
};
// Vault payloads: checked in ./vault-ipc (docs/vault.md).
const texts = (value: unknown, maximumItems: number, maximumLength: number): string[] => {
  if (!Array.isArray(value) || value.length > maximumItems) throw new Error("Invalid desktop request");
  return value.map((item) => text(item, maximumLength));
};

// The Settings window may use only these channels. All other workspace,
// Session, browser and attachment actions reject it before any handler runs.
const SETTINGS_CHANNELS = new Set(['desktop:get-snapshot', 'desktop:get-model-settings', 'desktop:set-model-settings', 'desktop:get-vault-items', 'desktop:add-vault-item', 'desktop:remove-vault-item', 'desktop:update-vault-item', 'desktop:import-vault-csv', 'desktop:get-member-identity', 'desktop:get-env-keys', 'desktop:set-env-key', 'desktop:remove-env-key', 'desktop:get-profile-files', 'desktop:save-profile-file', 'desktop:add-connection', 'desktop:remove-connection', 'desktop:rename-connection', 'desktop:add-group', 'desktop:rename-group', 'desktop:remove-group', 'desktop:assign-group', 'desktop:get-app-icon', 'desktop:set-app-icon', 'desktop:get-mcp', 'desktop:save-mcp', 'desktop:set-mcp-approval', 'desktop:import-claude-mcp', 'desktop:show-mcp-file']);
// A separate browser window may use only its own browser controls.
const BROWSER_WINDOW_CHANNELS = new Set(['desktop:get-snapshot', 'desktop:open-browser', 'desktop:browser-bounds', 'desktop:browser-action', 'desktop:browser-control', 'desktop:set-browser-mode', 'desktop:browser-tab']);
// A Remote browser window may use only its own screen, its snapshot and the clipboard.
const REMOTE_SCREEN_CHANNELS = new Set(['desktop:get-snapshot', 'desktop:remote-screen-connect', 'desktop:remote-screen-clipboard', 'desktop:copy-text']);
const registerDesktopApi = (): void => {
  const handle = (channel: string, listener: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (settingsWindow.owns(event.sender) && !SETTINGS_CHANNELS.has(channel)) throw new Error('Settings action unavailable');
      if (browser?.ownsWindow(event.sender) && !BROWSER_WINDOW_CHANNELS.has(channel)) throw new Error('Browser window action unavailable');
      if (remoteScreens.owns(event.sender) && !REMOTE_SCREEN_CHANNELS.has(channel)) throw new Error('Remote browser action unavailable');
      return listener(event, ...args);
    });
  };
  // A Session page's status bar names its connection; Settings opens on that connection's page.
  handle('desktop:open-settings', (event, connectionId: unknown) => {
    trustedSender(event);
    if (connectionId === undefined) { settingsWindow.open(); return; }
    const id = text(connectionId, 40);
    settingsWindow.open(service.snapshot().connections?.some(row => row.id === id) ? `connection:${id}` : undefined);
  });
  handle('desktop:add-connection', async (event, value: unknown) => {
    settingsSender(event); const request = object(value);
    await service.addConnection({ baseUrl: text(request.baseUrl, 300), code: text(request.code, 32), deviceName: text(request.deviceName, 64) });
  });
  handle('desktop:remove-connection', async (event, id: unknown) => {
    settingsSender(event); const selected = text(id, 40), key = service.snapshot().connections?.find(row => row.id === selected)?.connectionKey;
    if (key && [...tabs?.tabs.values() ?? []].some(tab => tab.connectionKey === key && tab.busy)) throw new Error('Wait for the current action before removing this connection.');
    await service.removeConnection(selected);
  });
  handle('desktop:rename-connection', async (event, id: unknown, name: unknown) => {
    settingsSender(event); await service.renameConnection(text(id, 40), text(name, 200));
  });
  // Connection groups (docs/connection-groups.md): Settings edits them; the sidebar switches the active group.
  const groupId = (value: unknown) => value === null ? null : text(value, 40);
  handle('desktop:add-group', async (event, name: unknown) => { settingsSender(event); await service.addGroup(text(name, 200)); });
  handle('desktop:rename-group', async (event, id: unknown, name: unknown) => { settingsSender(event); await service.renameGroup(text(id, 40), text(name, 200)); });
  handle('desktop:remove-group', async (event, id: unknown) => { settingsSender(event); await service.removeGroup(text(id, 40)); });
  handle('desktop:assign-group', async (event, connectionId: unknown, id: unknown) => { settingsSender(event); await service.assignConnection(text(connectionId, 40), groupId(id)); });
  handle('desktop:group-menu', (event, x: unknown, y: unknown) => {
    shellSender(event); const snapshot = service.snapshot(undefined, false), state = snapshot.connectionGroups;
    if (!state || !mainWindow || mainWindow.isDestroyed()) return;
    const unread = new Set(state.unread ?? []);
    const choose = (id: string | null) => void service.setActiveGroup(id).catch(() => {});
    const release = sidebarFloat?.owns(event.sender) ? sidebarFloat.holdForMenu() : undefined;
    const choices = groupChoices(state, unread);
    // macOS pop-up button style: the checked group opens over the switcher at the sidebar's bottom.
    Menu.buildFromTemplate([
      // The accelerators are shown only; tab-manager.ts handles Cmd+1 to Cmd+9.
      ...choices.map((choice, index) => ({ label: choice.unread ? `${choice.name}  ●` : choice.name, type: 'radio' as const, checked: choice.active,
        enabled: !state.unavailable, accelerator: index < 9 ? `CmdOrCtrl+${index + 1}` : undefined, registerAccelerator: false, click: () => choose(choice.id) })),
      { type: 'separator' as const },
      { label: 'Edit Groups…', click: () => settingsWindow.open('groups') },
    ]).popup({ window: mainWindow, ...menuPosition(x, y), positioningItem: Math.max(0, choices.findIndex(choice => choice.active)), callback: () => release?.() });
  });
  handle('desktop:get-app-icon', event => { settingsSender(event); return appIcon.state(); });
  handle('desktop:set-app-icon', (event, icon: unknown) => { settingsSender(event); return appIcon.set(icon); });
  handle('desktop:get-mcp', event => { settingsSender(event); return mcpHost.state(); });
  handle('desktop:save-mcp', (event, value: unknown) => { settingsSender(event); const body = text(value, 512 * 1024); return mcpResult(() => ({ ok: true, state: mcpHost.save(body) })); });
  handle('desktop:set-mcp-approval', (event, name: unknown, approval: unknown) => {
    settingsSender(event); const server = text(name, 64);
    if (approval !== 'ask' && approval !== 'auto') throw new Error('Invalid desktop request');
    return mcpResult(() => ({ ok: true, state: mcpHost.setApproval(server, approval) }));
  });
  handle('desktop:import-claude-mcp', event => { settingsSender(event); return mcpResult(() => ({ ok: true, ...mcpHost.importClaude() })); });
  handle('desktop:show-mcp-file', event => { settingsSender(event); shell.showItemInFolder(mcpHost.ensureFile()); });
  handle('desktop:get-vault-items', (event, key: unknown) => { trustedSender(event); return service.getVaultItems(text(key, 200)); });
  handle('desktop:add-vault-item', (event, key: unknown, item: unknown) => { trustedSender(event); return service.addVaultItem(text(key, 200), newVaultItem(item)); });
  handle('desktop:remove-vault-item', (event, key: unknown, id: unknown) => { trustedSender(event); return service.removeVaultItem(text(key, 200), text(id, 200)); });
  handle('desktop:update-vault-item', (event, key: unknown, id: unknown, change: unknown) => { trustedSender(event); return service.updateVaultItem(text(key, 200), text(id, 200), vaultItemChange(change)); });
  // The main process picks and reads the export file; its text never enters a renderer.
  handle('desktop:import-vault-csv', async (event, key: unknown) => {
    trustedSender(event);
    const parent = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const options: Electron.OpenDialogOptions = { title: 'Import passwords', properties: ['openFile'], filters: [{ name: 'CSV export', extensions: ['csv'] }, { name: 'All files', extensions: ['*'] }] };
    const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths[0]) return null;
    return service.importVaultCsv(text(key, 200), picked.filePaths[0]);
  });
  // API keys of the profile .env (docs/env-keys.md): a value goes to the server once.
  handle('desktop:restart-to-update', event => { shellSender(event); restartToUpdate(); });
  handle('desktop:get-member-identity', (event, key: unknown) => { trustedSender(event); return service.getMemberIdentity(text(key, 200)); });
  handle('desktop:get-env-keys', (event, key: unknown) => { trustedSender(event); return service.getEnvKeys(text(key, 200)); });
  handle('desktop:set-env-key', (event, key: unknown, name: unknown, value: unknown) => { trustedSender(event); return service.setEnvKey(text(key, 200), envKeyName(name), envKeyValue(value)); });
  handle('desktop:remove-env-key', (event, key: unknown, name: unknown) => { trustedSender(event); return service.removeEnvKey(text(key, 200), envKeyName(name)); });
  // SOUL.md, USER.md and MEMORY.md (docs/profile-files.md): the save carries the version it edited.
  handle('desktop:get-profile-files', (event, key: unknown) => { trustedSender(event); return service.getProfileFiles(text(key, 200)); });
  handle('desktop:save-profile-file', (event, key: unknown, kind: unknown, content: unknown, version: unknown, limit: unknown) => {
    trustedSender(event);
    return service.saveProfileFile(text(key, 200), profileFileKind(kind), profileFileContent(content), profileFileVersion(version),
      typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : undefined);
  });
  handle('desktop:get-model-settings', (event, key: unknown) => { trustedSender(event); return service.getModelSettings(text(key, 200)); });
  handle('desktop:set-model-settings', (event, key: unknown, provider: unknown, model: unknown, confirm: unknown) => {
    trustedSender(event);
    if (typeof confirm !== 'boolean') throw new Error('Invalid desktop request');
    return service.setModelSettings(text(key, 200), text(provider, 256), text(model, 256), confirm);
  });
  const browserTab = (event: Electron.IpcMainInvokeEvent) => {
    trustedSender(event);
    const owned = browser?.paneForWindow(event.sender);
    if (owned !== undefined) { const tab = tabs?.tabs.get(owned); if (!tab) throw new Error('Open a conversation or new chat first.'); return tab; }
    // A side chat panel uses its Session tab's browser.
    const tab = tabs?.browserOwner(event.sender) ?? (tabs?.activeTabId ? tabs.tabs.get(tabs.activeTabId) : undefined);
    if (!tab) throw new Error('Open a conversation or new chat first.');
    return tab;
  };
  handle('desktop:open-browser', (event, url: unknown) => browser?.open(browserTab(event).id, url === undefined ? undefined : text(url, 4096)));
  handle('desktop:browser-bounds', (event, value: unknown) => {
    browserSender(event); const b = object(value), bounds = { x: Number(b.x), y: Number(b.y), width: Number(b.width), height: Number(b.height), visible: b.visible === true };
    if (browser?.ownsWindow(event.sender)) browser.setWindowBounds(event.sender, bounds); else browser?.setBounds(bounds);
  });
  handle('desktop:browser-action', (event, action: unknown) => {
    browserSender(event); const tab = browserTab(event), fromShell = event.sender === mainWindow?.webContents;
    if (!['back', 'forward', 'reload', 'stop', 'close'].includes(action as string)) throw new Error('Invalid browser action');
    browser?.action(tab.id, action as 'back' | 'forward' | 'reload' | 'stop' | 'close');
    if (action === 'close' && fromShell) tab.view.webContents.focus();
  });
  handle('desktop:browser-tab', (event, action: unknown, tabId: unknown) => {
    browserSender(event); const tab = browserTab(event);
    if (!['new', 'select', 'close', 'next', 'previous'].includes(action as string)) throw new Error('Invalid browser action');
    browser?.tab(tab.id, action as BrowserTabAction, tabId === undefined ? undefined : text(tabId, 40));
  });
  handle('desktop:set-browser-mode', (event, mode: unknown) => {
    browserSender(event); if (mode !== 'sidebar' && mode !== 'window') throw new Error('Invalid browser mode');
    browser?.setMode(mode);
  });
  handle('desktop:browser-control', (event, action: unknown) => {
    browserSender(event); const tab = browserTab(event);
    if (!['stop', 'resume', 'done'].includes(action as string)) throw new Error('Invalid browser action');
    browser?.control(tab.id, action as 'stop' | 'resume' | 'done');
  });
  handle('desktop:preview-attachment', async (event, id: unknown, sequence: unknown) => {
    const tab = browserTab(event), thread = target(event), key = tab.connectionKey;
    // The page that asked: the tab itself, or one of its side chat panels.
    const asker = tabs?.sender(event.sender) ?? tab;
    const attachmentId = text(id, 200);
    if (sequence !== undefined && (!Array.isArray(sequence) || sequence.length > 500)) throw new Error('Invalid desktop request');
    const ids = sequence === undefined ? [] : sequence.map(value => text(value, 200));
    // A published HTML page opens at its own link, where its images and videos load.
    const page = service.attachmentPage(attachmentId, thread);
    if (page) { await browser?.open(tab.id, browserUrl(page), { newTab: true }); return; }
    const current = () => tabs?.tabs.get(tab.id) === tab && (asker === tab || tabs?.panels.get(asker.id) === asker) && asker.threadId === thread && tab.connectionKey === key && service.hasConnection(key);
    const sibling = (assets: Array<{ id: string; name: string }>) => async (name: string) => {
      const matches = assets.filter(item => item.name === name);
      if (!current() || matches.length !== 1) return undefined;
      const resource = await service.attachmentPreview(matches[0].id, thread);
      return current() ? resource : discardPreview(resource);
    };
    // Several attachments: a gallery of all of them, opened at the chosen one.
    const items = ids.length > 1 ? service.previewItems(thread, ids) : [];
    const start = items.findIndex(item => item.id === attachmentId);
    if (items.length > 1 && start >= 0) {
      const request = browser?.startPreview(tab.id);
      if (!request?.current()) return;
      return browser?.gallery(tab.id, items, start, async index => {
        if (!current()) return undefined;
        const file = await service.attachmentPreview(items[index].id, thread);
        return current() ? file : discardPreview(file);
      }, sibling(service.previewResources(thread)));
    }
    const request = browser?.startPreview(tab.id);
    let file;
    try { file = await service.attachmentPreview(attachmentId, thread); } catch (error) { request?.failed(); throw error; }
    if (!current() || !request?.current() || !browser) { discardPreview(file); return; }
    return browser.document(tab.id, file, sibling(service.previewResources(thread)));
  });
  handle('desktop:preview-local-file', async (event, input: unknown) => {
    const tab = browserTab(event);
    if (tab.kind !== 'new') throw new Error('Local preview is for new chat only.');
    const request = browser?.startPreview(tab.id);
    let file;
    try { file = await localPreview(input); } catch (error) { request?.failed(); throw error; }
    if (tabs?.tabs.get(tab.id) !== tab || tab.kind !== 'new' || !request?.current() || !browser) { discardPreview(file); return; }
    return browser.document(tab.id, file);
  });
  handle('desktop:new-tab', (event, channelId: unknown, automation: unknown) => { trustedSender(event); if (automation !== undefined && typeof automation !== 'boolean') throw new Error('Invalid desktop request');
    tabs?.newTab(channelId === undefined ? undefined : text(channelId, 200), automation === true); });
  handle('desktop:activate-tab', (event, id: unknown) => { shellSender(event); tabs?.activate(text(id, 200)); });
  handle('desktop:close-tab', (event, id: unknown) => { shellSender(event); tabs?.close(text(id, 200)); });
  handle('desktop:tab-menu', (event, id: unknown, x: unknown, y: unknown) => {
    shellSender(event); const manager = tabs, tabId = text(id, 200);
    if (!manager || !mainWindow || mainWindow.isDestroyed()) return;
    const items = manager.menu(tabId);
    const position = menuPosition(x, y);
    Menu.buildFromTemplate(items.map(item => ({ label: item.label, enabled: item.enabled, click: () => {
      if (manager !== tabs || !manager.tabs.has(tabId)) return;
      try { manager.menuAction(tabId, item.action); } catch { /* A busy tab stays open. */ }
    } }))).popup({ window: mainWindow, ...position });
  });
  handle('desktop:session-card', async (event, value: unknown) => {
    shellSender(event); const card = sessionCardRequest(value);
    if (card) await sessionCard.show(card); else sessionCard.hide();
  });
  // Token usage: the sidebar (main window) reads any row; a Session page reads only its own Session.
  handle('desktop:thread-usage', async (event, id: unknown) => {
    trustedSender(event); const threadId = text(id, 200), page = tabs?.sender(event.sender);
    if (page) { if (threadId !== target(event)) throw new Error('Tab target mismatch'); }
    else if (!isShell(event.sender)) throw new Error('Shell action required');
    return service.threadUsage(threadId);
  });
  // Provider usage limits of the Session's connection, with the same access rule as its token usage.
  handle('desktop:provider-usage', async (event, id: unknown) => {
    trustedSender(event); const threadId = text(id, 200), page = tabs?.sender(event.sender);
    if (page) { if (threadId !== target(event)) throw new Error('Tab target mismatch'); }
    else if (!isShell(event.sender)) throw new Error('Shell action required');
    return service.providerUsage(threadId);
  });
  // Member lists belong to the requesting Session page, never another tab/connection.
  handle('desktop:external-members', (event, id: unknown) => {
    const threadId = text(id, 200);
    if (threadId !== target(event)) throw new Error('Tab target mismatch');
    return service.externalMembers(threadId);
  });
  // Menus of the main window (sidebar Session rows) and of a Session page (its status bar).
  // The renderer builds the items; only the chosen id comes back. A Session page gives view coordinates.
  handle('desktop:context-menu', (event, items: unknown, x: unknown, y: unknown) => {
    trustedSender(event); const page = tabs?.sender(event.sender);
    if (!isShell(event.sender) && page?.kind !== 'session') throw new Error('Shell action required');
    const entries = contextMenuItems(items), owner = mainWindow;
    if (!owner || owner.isDestroyed()) return null;
    // A menu of the floating sidebar keeps it shown until the menu closes.
    const release = sidebarFloat?.owns(event.sender) ? sidebarFloat.holdForMenu() : undefined;
    if (page && Number.isFinite(x) && Number.isFinite(y)) { const origin = tabs!.contentOrigin(); x = (x as number) + origin.x; y = (y as number) + origin.y; }
    return new Promise<string | null>(resolve => {
      let settled = false; const finish = (id: string | null) => { if (!settled) { settled = true; resolve(id); } };
      Menu.buildFromTemplate(entries.map(item => 'separator' in item ? { type: 'separator' as const } : { label: item.label, enabled: item.enabled !== false,
        ...(item.checked === undefined ? {} : { type: 'checkbox' as const, checked: item.checked }), click: () => finish(item.id) }))
        // macOS can report the close before the click; a short wait lets the click win.
        .popup({ window: owner, ...menuPosition(x, y), callback: () => { release?.(); setTimeout(() => finish(null), 150); } });
    });
  });
  handle('desktop:complete-new-tab', event => { trustedSender(event); tabs?.complete(event.sender); });
  // Automations: the sidebar lists and opens jobs; an Automation tab reads only its own job.
  handle('desktop:list-automations', (event, value: unknown) => {
    trustedSender(event);
    if (!isShell(event.sender) && !tabs?.isAutomationList(event.sender)) throw new Error('Shell action required');
    if (value === undefined) return service.automations();
    const input = object(value), cursors: Record<string, string> = {};
    if (Object.keys(input).length > 20) throw new Error('Invalid desktop request');
    for (const [key, cursor] of Object.entries(input)) cursors[text(key, 200)] = text(cursor, 2000);
    return service.automations(cursors);
  });
  handle('desktop:open-automation-list', event => { shellSender(event); tabs?.openAutomationList(); });
  // Remote browser (docs/remote-screen.md): the sidebar opens a connection's window; the window connects only its own screen.
  handle('desktop:open-remote-screen', (event, connectionKey: unknown) => { shellSender(event); remoteScreens.open(text(connectionKey, 200)); });
  handle('desktop:remote-screen-connect', (event, id: unknown) => {
    trustedSender(event); const request = text(id, 64);
    const endpoint = service.remoteScreenEndpoint(remoteScreens.target(event.sender));
    if (!endpoint) throw new Error('offline');
    const { port1, port2 } = new MessageChannelMain();
    const stop = relayRemoteScreen(port1, endpoint);
    event.sender.once('destroyed', stop);
    event.sender.postMessage('desktop:remote-screen-port', request, [port2]);
  });
  // Cmd+V on the remote screen: this Mac's clipboard text, for Remote browser windows only.
  handle('desktop:remote-screen-clipboard', async event => {
    trustedSender(event); remoteScreens.target(event.sender);
    const value = await clipboard.readText(); return value.length <= 1_000_000 ? value : '';
  });
  // An Automation tab changes only its own job; the renderer never names another job.
  handle('desktop:control-automation', async (event, control: unknown, schedule: unknown) => {
    trustedSender(event); const manager = tabs; if (!manager) throw new Error('Window unavailable');
    const tab = manager.automationTarget(event.sender);
    if (control !== 'pause' && control !== 'resume' && control !== 'run' && control !== 'schedule') throw new Error('Invalid desktop request');
    const job = await service.controlAutomation(tab.automationId, control, control === 'schedule' ? text(schedule, 200) : undefined);
    manager.setTabTitle(tab, job.name);
    return job;
  });
  // Delete closes every tab of the job and tells the lists to reload. Its conversations stay.
  handle('desktop:delete-automation', async event => {
    trustedSender(event); const manager = tabs; if (!manager) throw new Error('Window unavailable');
    const { automationId } = manager.automationTarget(event.sender);
    await service.deleteAutomation(automationId);
    manager.automationDeleted(automationId);
  });
  handle('desktop:open-automation-editor', async event => {
    trustedSender(event); const manager = tabs; if (!manager) throw new Error('Window unavailable');
    return service.automationEditor(manager.automationTarget(event.sender).automationId);
  });
  handle('desktop:open-automation', (event, id: unknown, title: unknown) => {
    trustedSender(event);
    if (!isShell(event.sender) && !tabs?.isAutomationList(event.sender)) throw new Error('Shell action required');
    tabs?.openAutomation(text(id, 300), text(title, 400));
  });
  handle('desktop:get-automation', async (event, before: unknown) => {
    trustedSender(event); const manager = tabs; if (!manager) throw new Error('Window unavailable');
    const tab = manager.automationTarget(event.sender);
    if (before !== undefined && (!Number.isSafeInteger(before) || (before as number) < 0)) throw new Error('Invalid desktop request');
    const page = await service.automation(tab.automationId, before as number | undefined);
    if (page.state === 'ok' && before === undefined) manager.setTabTitle(tab, page.automation.name);
    return page;
  });
  // Floating sidebar (docs/desktop-sidebar-float.md). Only the main window's page turns it on or off.
  handle('desktop:sidebar-float', (event, value: unknown) => {
    trustedSender(event); if (event.sender !== mainWindow?.webContents) throw new Error('Shell action required');
    sidebarFloat?.configure(sidebarFloatState(value));
  });
  // The pointer at the window's left edge: the main window's page, or the active Session page while it starts there.
  handle('desktop:sidebar-edge', event => {
    trustedSender(event);
    if (event.sender === mainWindow?.webContents || tabs?.atLeftEdge(event.sender)) sidebarFloat?.edge();
  });
  // The floating sidebar's dialogs open in the main window; only a validated kind and ID cross.
  handle('desktop:sidebar-command', (event, value: unknown) => {
    trustedSender(event); if (!sidebarFloat?.owns(event.sender)) throw new Error('Sidebar action required');
    const command = sidebarCommand(value);
    sidebarFloat.hide();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (command.kind !== 'pin') mainWindow.webContents.focus();
    mainWindow.webContents.send('desktop:sidebar-command', command);
  });
  handle('desktop:content-bounds', (event, value: unknown) => { shellSender(event); const bounds = object(value); tabs?.setBounds({ x: Number(bounds.x), y: Number(bounds.y), width: Number(bounds.width), height: Number(bounds.height), visible: bounds.visible === true }); });
  handle("desktop:open-session-link", (event, value: unknown) => {
    trustedSender(event);
    // A tab's message can hold a short link; it resolves against that tab's Session.
    const context = tabs?.sender(event.sender) ? target(event) : undefined;
    service.openSessionLink(text(value, 4096), context);
  });
  handle("desktop:copy-session-link", (event, id: unknown) => {
    if (id === undefined) { clipboard.writeText(service.sessionLink(target(event))); return; }
    shellSender(event); clipboard.writeText(service.sessionLink(text(id, 200)));
  });
  // A Session page's status bar label: the main window opens its search with that label. Only the label text crosses windows.
  // The search dialog hides the Session view, so the main window's own page takes the keyboard focus.
  // Shift+Cmd+E in a page: search the web for the selected text, in that page's browser panel.
  handle("desktop:search-web", (event, value: unknown) => {
    trustedSender(event); if (event.sender !== mainWindow?.webContents && !tabs?.sender(event.sender)) throw new Error('Shell action required');
    const url = webSearchUrl(text(value, 4000)); if (url) openWebLink(event.sender, url);
  });
  handle("desktop:search-label", (event, label: unknown) => {
    trustedSender(event); const value = text(label, 1024);
    if (!value.trim() || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.focus();
    mainWindow.webContents.send("desktop:search-label", value);
  });
  // A Session page's Project name: the main window's sidebar shows that Project. Only the Project id crosses windows.
  handle("desktop:reveal-project", (event, channelId: unknown) => {
    trustedSender(event); const id = text(channelId, 200);
    if (!mainWindow || mainWindow.isDestroyed() || !service.snapshot().channels.some(channel => channel.id === id)) return;
    mainWindow.webContents.send("desktop:reveal-project", id);
  });
  handle("desktop:get-snapshot", (event) => { trustedSender(event); if (settingsWindow.owns(event.sender)) return settingsWindow.snapshot(); if (remoteScreens.owns(event.sender)) return remoteScreens.snapshot(event.sender); if (browser?.ownsWindow(event.sender)) return browser.windowSnapshot(event.sender); return tabs?.snapshot(event.sender) ?? service.snapshot(); });
  handle("desktop:pair", async (event, value: unknown) => {
    shellSender(event);
    if (!value || typeof value !== "object") throw new Error("Invalid desktop request");
    const request = value as Partial<PairingRequest>;
    await service.pair({ baseUrl: text(request.baseUrl, 300), code: text(request.code, 32), deviceName: text(request.deviceName, 64) });
  });
  handle("desktop:cancel-pairing", async (event) => { trustedSender(event); await service.cancelPairing(); });
  handle("desktop:forget-connection", async (event) => { shellSender(event); await service.forgetConnection(); });
  handle("desktop:load-local-drafts", async (event, id: unknown) => { trustedSender(event); const identity = text(id, 24), manager = tabs, tab = manager?.sender(event.sender), saved = tab ? await service.loadLocalDrafts(identity) : await service.loadWorkspaceDrafts(); if (manager !== tabs || !service.hasConnection(identity) || tab && identity !== tab.connectionKey) throw new Error('Draft identity changed'); if (!tab) { manager?.draftThreads.clear(); for (const [threadId, draft] of Object.entries(saved)) if (draft.text.trim() || draft.attachments.length) manager?.draftThreads.add(threadId); manager?.publish(); return saved; } return tab.threadId && saved[tab.threadId] ? { [tab.threadId]: saved[tab.threadId] } : {}; });
  handle("desktop:save-local-draft", async (event, id: unknown, threadId: unknown, value: unknown) => { trustedSender(event); const targetId = text(threadId, 200), manager = tabs; if (manager?.sender(event.sender) && targetId !== target(event)) throw new Error('Draft target mismatch'); await service.saveLocalDraft(text(id, 24), targetId, value); if (manager !== tabs) return; if (manager && updateDraftPresence(manager.draftThreads, targetId, object(value))) manager.publish(); });
  handle("desktop:select-channel", async (event, id: unknown) => { shellSender(event); await service.selectChannel(text(id, 200)); });
  handle("desktop:select-thread", async (event, id: unknown) => { trustedSender(event); await service.selectThread(text(id, 200)); });
  handle("desktop:close-session-page", (event, id: unknown) => { shellSender(event); const tab = [...tabs?.tabs.values() ?? []].find(item => item.threadId === text(id, 200)); if (tab) tabs?.close(tab.id); });
  // A visible page only: the active tab, or the front side chat panel of its right column.
  handle("desktop:result-read", async (event, id: unknown, version: unknown, ref: unknown) => { const threadId = target(event), tab = tabs?.sender(event.sender); if (text(id, 200) !== threadId || tab && !tabs?.snapshot(event.sender).tabActive || !mainWindow?.isFocused() || mainWindow.isMinimized()) return; if (typeof version === "number" && typeof ref === "number") await service.markResultRead(threadId, version, ref); });
  handle("desktop:retry-connection", async (event) => { trustedSender(event); await service.retryConnection(); });
  handle("desktop:dismiss-error", (event, id: unknown) => { trustedSender(event); service.dismissError(typeof id === "string" && id ? text(id, 200) : undefined); });
  handle("desktop:create-channel", async (event, value: unknown) => { shellSender(event); const input = object(value); return service.createChannel(text(input.connectionKey, 24), { name: text(input.name, 120), description: text(input.description, 4000) } satisfies ChannelInput); });
  handle("desktop:get-project-workspace", async (event, id: unknown) => { shellSender(event); return service.getProjectWorkspace(text(id, 200)); });
  handle("desktop:save-project-agents", async (event, id: unknown, content: unknown, previous: unknown) => { shellSender(event); return service.saveProjectAgents(text(id, 200), text(content, 10 * 1024 * 1024), previous === null ? null : text(previous, 80)); });
  handle("desktop:set-project-folder", async (event, id: unknown, path: unknown) => { shellSender(event); return service.setProjectFolder(text(id, 200), path === null ? null : text(path, 4096)); });
  handle("desktop:update-channel", async (event, id: unknown, value: unknown) => { trustedSender(event); const input = object(value); await service.updateChannel(text(id, 200), { name: text(input.name, 120), description: text(input.description, 4000) }); });
  handle("desktop:delete-channel", async (event, id: unknown) => { trustedSender(event); await service.deleteChannel(text(id, 200)); });
  handle("desktop:archive-channel", async (event, id: unknown) => { trustedSender(event); await service.archiveChannel(text(id, 200)); });
  handle("desktop:create-thread", async (event, value: unknown) => {
    trustedSender(event); const input = object(value), tab = tabs?.sender(event.sender);
    const model = input.model === undefined ? undefined : object(input.model);
    if (input.confirmModel !== undefined && (typeof input.confirmModel !== 'boolean' || !model)) throw new Error('Invalid desktop request');
    const request = { title: text(input.title, 200), clientThreadId: text(input.clientThreadId, 80), ...(input.channelId === undefined ? {} : { channelId: text(input.channelId, 200) }),
      ...(model ? { model: { provider: text(model.provider, 256), model: text(model.model, 256) }, confirmModel: input.confirmModel === true } : {}) } satisfies ThreadInput;
    if (!tab) return service.createThread(request);
    const qualifiedId = service.threadIdentity(request.clientThreadId, request.channelId);
    if (tab.kind !== 'new' || tab.threadId && tab.threadId !== qualifiedId) throw new Error('Tab target mismatch');
    if (tab.busy) throw new Error('Action already in progress');
    tab.connectionKey = service.connectionForChannel(request.channelId); tab.initialChannelId = request.channelId;
    tab.threadId = qualifiedId; tab.busy = true;
    try {
      const id = await service.createThread(tab.automationEditor ? { ...request, automationEditor: true } : request, false);
      // Nothing was created (model needs confirmation or was rejected): the tab keeps its target for the retry.
      if (typeof id !== 'string') return id;
      if (!tabs?.tabs.has(tab.id) || !service.hasConnection(tab.connectionKey) || id !== qualifiedId) throw new Error('Session creation not confirmed'); return id;
    }
    finally { tab.busy = false; tabs?.publish(); }
  });
  handle("desktop:start-thread", async (event, value: unknown) => {
    trustedSender(event); const input = object(value), tab = tabs?.sender(event.sender);
    const request = { title: text(input.title, 200), clientThreadId: text(input.clientThreadId, 80), text: text(input.text, 100_000), clientMessageId: text(input.clientMessageId, 100),
      ...(input.channelId === undefined ? {} : { channelId: text(input.channelId, 200) }) } satisfies StartThreadInput;
    if (!tab) { const id = await service.startThread(request); void service.selectThread(id); return id; }
    const qualifiedId = service.threadIdentity(request.clientThreadId, request.channelId);
    if (tab.kind !== 'new' || tab.threadId && tab.threadId !== qualifiedId) throw new Error('Tab target mismatch');
    if (tab.busy) throw new Error('Action already in progress');
    tab.connectionKey = service.connectionForChannel(request.channelId); tab.initialChannelId = request.channelId;
    tab.threadId = qualifiedId; tab.busy = true;
    try {
      const id = await service.startThread(tab.automationEditor ? { ...request, automationEditor: true } : request);
      if (!tabs?.tabs.has(tab.id) || !service.hasConnection(tab.connectionKey) || id !== qualifiedId) throw new Error('Session start not confirmed');
      return id;
    }
    finally { tab.busy = false; tabs?.publish(); }
  });
  handle("desktop:rename-thread", async (event, id: unknown, title: unknown) => { trustedSender(event); if (tabs?.sender(event.sender) && text(id, 200) !== target(event)) throw new Error('Tab target mismatch'); await service.renameThread(text(id, 200), text(title, 200)); });
  handle('desktop:save-thread-labels', async (event, id: unknown, markers: unknown, timestamp: unknown, connectionKey: unknown) => { trustedSender(event); if (tabs?.sender(event.sender) && text(id, 200) !== target(event)) throw new Error('Tab target mismatch'); return service.saveThreadLabels(text(id, 200), validateLabels(markers), labelTimestamp(timestamp), text(connectionKey, 200)); });
  handle("desktop:archive-thread", async (event, id: unknown) => { trustedSender(event); if (tabs?.sender(event.sender) && text(id, 200) !== target(event)) throw new Error('Tab target mismatch'); await service.archiveThread(text(id, 200)); });
  handle("desktop:load-older", async (event) => { await service.loadOlder(target(event)); });
  handle("desktop:get-channel-info", async (event, id: unknown) => { trustedSender(event); return service.getChannelInfo(text(id, 200)); });
  handle("desktop:send-message", async (event, value: unknown) => { const threadId = target(event), input = object(value), tab = tabs?.sender(event.sender), manager = tabs; if (tab?.busy) throw new Error('Action already in progress'); if (tab) tab.busy = true; try { await service.sendMessage({ text: text(input.text, 100_000), attachmentIds: texts(input.attachmentIds, 8, 200), ...(input.clientMessageId === undefined ? {} : { clientMessageId: text(input.clientMessageId, 100) }) } satisfies SendMessageInput, threadId); if (manager === tabs) { manager?.draftThreads.delete(threadId); manager?.publish(); } } finally { if (tab) tab.busy = false; } });
  handle("desktop:retry-message", async (event, id: unknown) => { await service.retryMessage(text(id, 128), target(event)); });
  const refSeq = (value: unknown): number => { if (!Number.isSafeInteger(value) || (value as number) <= 0) throw new Error('Invalid desktop request'); return value as number; };
  handle("desktop:branch-message", async (event, ref: unknown) => {
    const threadId = target(event), tab = tabs?.sender(event.sender);
    if (tab?.parentId) return { ok: false, reason: 'unavailable' };
    if (tab?.busy) return { ok: false, reason: 'busy' };
    if (tab) tab.busy = true;
    try { return await service.branchFromMessage(refSeq(ref), threadId); } finally { if (tab) tab.busy = false; }
  });
  // Side chats (docs/side-chat.md). Creation can wait up to 10 minutes for a busy Session, so it never
  // marks the tab busy: the user keeps writing in the Session meanwhile.
  handle("desktop:side-message", async (event, ref: unknown) => {
    const threadId = target(event), tab = tabs?.sender(event.sender), manager = tabs;
    if (!tab || tab.parentId || tab.kind !== 'session') return { ok: false, reason: 'unavailable' };
    const result = await service.sideFromMessage(refSeq(ref), threadId);
    if (!result.ok) return result;
    // The tab may have closed while the server waited; the side chat then opens in a new tab for its Session.
    if (manager === tabs && manager) { try { manager.openSideChat(result.threadId, manager.tabs.get(tab.id) === tab ? tab.view.webContents : undefined); } catch { return { ok: false, reason: 'failed' }; } }
    return { ok: true };
  });
  handle("desktop:open-side-chat", (event, id: unknown) => { trustedSender(event); tabs?.openSideChat(text(id, 200), event.sender); });
  handle("desktop:close-side-panel", (event, id: unknown) => { shellSender(event); tabs?.closeSide(text(id, 200)); });
  handle("desktop:select-right-tab", (event, key: unknown) => { shellSender(event); tabs?.selectRightTab(text(key, 200)); });
  handle("desktop:side-panel-bounds", (event, value: unknown) => { shellSender(event); const b = object(value); tabs?.setSideBounds({ x: Number(b.x), y: Number(b.y), width: Number(b.width), height: Number(b.height), visible: b.visible === true }); });
  handle("desktop:focus-side-anchor", async (event, id: unknown) => { shellSender(event); await tabs?.focusSideAnchor(text(id, 200)); });
  handle("desktop:send-to-main", (event, ref: unknown) => { trustedSender(event); if (!tabs?.panelOf(event.sender)) throw new Error('Side chat required'); tabs.sendToMain(event.sender, refSeq(ref)); });
  handle("desktop:message-sources", async (event, ref: unknown) => service.messageSources(refSeq(ref), target(event)));
  handle("desktop:copy-text", (event, value: unknown) => { trustedSender(event); clipboard.writeText(text(value, 1_000_000)); });
  handle("desktop:export-message", async (event, value: unknown) => service.exportMessage(text(value, 1_000_000), target(event)));
  handle("desktop:export-conversation", async (event) => service.exportConversation(target(event)));
  handle("desktop:retry-latest", async (event) => { await service.retryLatest(target(event)); });
  handle("desktop:stop-thread", async (event) => { await service.stopThread(target(event)); });
  // true/false = on/off; a string = the id of a reply mode that the bridge declared (the SDK checks it against the Thread).
  handle("desktop:fetch-external-file", async (event, command: unknown) => { if (typeof command !== 'string' || command.length > 133) throw new Error('Invalid desktop request'); return service.fetchExternalFile(command, target(event)); });
  handle("desktop:run-external-action", async (event, command: unknown) => { if (typeof command !== 'string' || command.length > 133) throw new Error('Invalid desktop request'); return service.runExternalAction(command, target(event)); });
  handle("desktop:switch-auto-reply", async (event, choice: unknown) => { if (typeof choice !== 'boolean' && !(typeof choice === 'string' && /^[a-z][a-z0-9_-]{0,15}$/.test(choice))) throw new Error('Invalid desktop request'); await service.switchAutoReply(choice, target(event)); });
  handle("desktop:cancel-queued", async (event, id: unknown) => { await service.cancelQueued(text(id, 200), target(event)); });
  handle("desktop:answer-vault-prompt", (event, id: unknown, answer: unknown) => service.answerVaultPrompt(text(id, 200), vaultAnswer(answer), target(event)));
  handle("desktop:answer-interaction", async (event, id: unknown, choice: unknown) => { await service.answerInteraction(text(id, 200), text(choice, 4000), target(event)); });
  handle("desktop:pick-attachments", async (event, threadId: unknown) => { const id = target(event); if (threadId !== undefined && text(threadId, 200) !== id) throw new Error('Tab target mismatch'); return service.pickAndUploadAttachments(id); });
  handle("desktop:drop-attachments", async (event, paths: unknown, threadId: unknown) => { const id = target(event), tab = tabs?.sender(event.sender); if (threadId !== undefined && text(threadId, 200) !== id) throw new Error('Tab target mismatch'); if (tab?.busy) throw new Error('Action already in progress'); if (tab) tab.busy = true; try { return await service.uploadAttachmentInputs(attachmentInputs(paths), id); } finally { if (tab) tab.busy = false; } });
  handle("desktop:delete-attachment", async (event, id: unknown) => { await service.deleteUnattachedAttachment(text(id, 200), target(event)); });
  handle("desktop:list-session-files", (event, list: unknown, after: unknown) => {
    const threadId = target(event);
    if (list !== 'delivered' && list !== 'uploaded') throw new Error('Invalid desktop request');
    return service.sessionFiles(threadId, list, after === undefined ? undefined : text(after, 200));
  });
  handle("desktop:prepare-session-file", (event, id: unknown) => service.prepareSessionFile(target(event), text(id, 200)));
  handle("desktop:search-files", (event, query: unknown, labels: unknown, cursors: unknown) => {
    trustedSender(event); // The search dialog opens in the main window and in Session tabs.
    if (!Array.isArray(labels) || labels.length > 10) throw new Error('Invalid desktop request');
    const input = cursors === undefined ? undefined : object(cursors), next: Record<string, string> = {};
    if (input && Object.keys(input).length > 20) throw new Error('Invalid desktop request');
    for (const [key, cursor] of Object.entries(input ?? {})) next[text(key, 200)] = text(cursor, 200);
    return service.searchFiles(text(query, 200), labels.map(label => text(label, 1024)), input ? next : undefined);
  });
  handle("desktop:search-messages", (event, query: unknown, labels: unknown, refine: unknown) => {
    trustedSender(event); // Same dialog as file search.
    if (!Array.isArray(labels) || labels.length > 10 || typeof refine !== 'boolean') throw new Error('Invalid desktop request');
    return service.searchMessages(text(query, 200), labels.map(label => text(label, 1024)), refine);
  });
  handle("desktop:open-session-file", async (event, threadId: unknown, id: unknown, action: unknown) => {
    trustedSender(event);
    if (action !== 'open' && action !== 'save') throw new Error('Invalid desktop request');
    const thread = text(threadId, 200), attachmentId = text(id, 200);
    await service.openSessionFile(thread, attachmentId, action);
  });
  handle("desktop:open-message", async (event, threadId: unknown, refSeq: unknown) => {
    trustedSender(event);
    if (typeof refSeq !== 'number' || !Number.isSafeInteger(refSeq) || refSeq <= 0) throw new Error('Invalid desktop request');
    await service.openMessage(text(threadId, 200), refSeq);
  });
  handle("desktop:preview-image", async (event, id: unknown) => { return service.previewAttachmentImage(text(id, 200), target(event)); });
  handle("desktop:download-attachment", async (event, id: unknown, action: unknown) => {
    const threadId = target(event), attachmentId = text(id, 200);
    if (action !== "save" && action !== "open") throw new Error("Invalid desktop request");
    // Open externally on a published HTML page: the system browser loads the page with its resources.
    const page = action === "open" ? service.attachmentPage(attachmentId, threadId) : undefined;
    if (page) { if (!isSystemBrowserUrl(page)) throw new Error("Invalid desktop request"); await shell.openExternal(page); return; }
    // Progress goes only to the window that asked, at most about 5 times a second.
    let last = 0;
    await service.downloadAttachment(attachmentId, action, threadId, (received, total) => {
      const now = Date.now();
      if (received !== 0 && received !== total && now - last < 200) return;
      last = now;
      if (!event.sender.isDestroyed()) event.sender.send("desktop:download-progress", { attachmentId, received, total });
    });
  });
};

const createMainWindow = (): BrowserWindow => {
  const window = new BrowserWindow({
    title: "Hermes",
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 520,
    show: false,
    backgroundColor: "#f9fafb",
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
    },
  });
  mainWindow = window;
  publishedSnapshot = undefined;
  browser = new DesktopBrowserSidebar(window, () => tabs?.publish(), (contents, skip) => tabs?.attachShortcuts(contents, skip), {
    preload: join(__dirname, '../preload/browser-page.cjs'),
    popupPreload: join(__dirname, '../preload/browser-popup.cjs'),
    windowRenderer: { html: join(__dirname, '../renderer/index.html'), preload: join(__dirname, '../preload/index.cjs'), secure: secureSettings },
    focusChanged: () => browserControl?.sync(),
    signIn: (parent, challenge) => askHttpAuth(parent, __dirname, secureSettings, challenge),
    // One persistent login partition per Project (Channel) and server.
    partitionFor: tabId => {
      const tab = tabs?.tabs.get(tabId);
      const channel = tab?.threadId ? service.snapshot(undefined, false).threads.find(thread => thread.id === tab.threadId)?.channelId : tab?.initialChannelId;
      return browserPartition(tab?.connectionKey, channel);
    },
  });
  const secureTabPage = (contents: Electron.WebContents): void => {
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.setWindowOpenHandler(({ url, disposition }) => { if (parseSessionLink(url)) service.openSessionLink(url); else openWebLink(contents, url, disposition); return { action: 'deny' }; });
    contents.on('will-navigate', (event, url) => { if (parseSessionLink(url)) { event.preventDefault(); service.openSessionLink(url); } else if (!isSameDocumentNavigation(contents.getURL(), url)) event.preventDefault(); });
    contents.on('will-redirect', event => event.preventDefault());
    attachPageMenu(contents);
  };
  tabs = new DesktopTabManager(window, service, __dirname, secureTabPage, browser, () => settingsWindow.open(), () => browserControl?.sync());
  tabs.updateReady = updateReadyVersion(updater.state);
  sidebarFloat = new SidebarFloat({ window, directory: __dirname, secure: secureTabPage, shortcuts: contents => tabs?.attachShortcuts(contents),
    snapshot: () => tabs?.snapshot() ?? service.snapshot(), pointer: () => screen.getCursorScreenPoint(),
    restoreFocus: () => tabs?.focusActivePage(), hidden: () => sessionCard.hide() });
  tabs.float = sidebarFloat;
  window.on('focus', () => { browserControl?.sync(); tabs?.windowFocused(); }); window.on('blur', () => browserControl?.sync());

  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(({ url, disposition }) => {
    if (parseSessionLink(url)) service.openSessionLink(url);
    else openWebLink(window.webContents, url, disposition);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (parseSessionLink(url)) { event.preventDefault(); service.openSessionLink(url); return; }
    if (!isSameDocumentNavigation(window.webContents.getURL(), url)) event.preventDefault();
  });
  window.webContents.on("will-redirect", (event) => event.preventDefault());
  attachPageMenu(window.webContents);
  // The title comes from the active tab (tab-manager.ts), not from the page's <title>.
  window.on("page-title-updated", (event) => event.preventDefault());
  window.once("ready-to-show", () => { window.show(); sessionCard.prepare(); });
  // The card belongs to a row at a fixed place; any window change closes it.
  for (const name of ['blur', 'move', 'resize', 'minimize', 'hide', 'enter-full-screen', 'leave-full-screen'] as const) window.on(name as 'blur', () => sessionCard.hide());
  // The floating sidebar belongs to the pointer at the window's left edge; a window change hides it.
  for (const name of ['resize', 'minimize', 'hide', 'enter-full-screen', 'leave-full-screen'] as const) window.on(name as 'resize', () => sidebarFloat?.hide());
  window.on('blur', () => sidebarFloat?.blur());
  // Tear down in "closed" only: a "close" can still be cancelled, and a cancelled close must leave working tabs.
  window.on("closed", () => {
    if (mainWindow !== window) return;
    mainWindow = null;
    settingsWindow.close(); sessionCard.dispose(); remoteScreens.dispose();
    sidebarFloat?.dispose(); sidebarFloat = undefined;
    tabs?.dispose(); tabs = undefined; browser = undefined;
    publishedSnapshot = undefined;
    service.closeSessionPages();
  });
  void window.loadFile(join(__dirname, "../renderer/index.html"));
  return window;
};

// Automatic updates of the installed app (docs/desktop-auto-update.md).
// Developer log of every update step and failure (no user content): <userData>/logs/update.log, at most about 2 MB.
const updateLogFile = join(app.getPath("userData"), "logs", "update.log");
const updateLog = (line: string): void => {
  console.log(`[update] ${line}`);
  try {
    mkdirSync(join(app.getPath("userData"), "logs"), { recursive: true });
    try { if (statSync(updateLogFile).size > 1_048_576) renameSync(updateLogFile, `${updateLogFile}.1`); } catch { /* No log yet. */ }
    appendFileSync(updateLogFile, `${new Date().toISOString()} ${line}\n`);
  } catch { /* The log must never stop an update. */ }
};
// Chromium's network stack: the same proxy settings as the rest of the app; no HTTP cache for the large zip.
const updateFetch: FetchLike = (url, init) => net.fetch(url, { headers: init?.headers, signal: init?.signal, cache: "no-store" }) as unknown as ReturnType<FetchLike>;
const updater = new DesktopUpdater({
  steps: {
    fetchFeed: url => fetchFeed(updateFetch, url, app.getVersion()),
    download: (entry, onProgress) => downloadUpdate({ fetchImpl: updateFetch, entry, dir: join(app.getPath("userData"), "updates"), onProgress }),
    stage: (file, entry) => stageWithSquirrel(autoUpdater, file, entry),
    quitAndInstall: () => autoUpdater.quitAndInstall(),
  },
  version: app.getVersion(), platform: process.platform, arch: process.arch,
  isPackaged: app.isPackaged, inApplications: process.platform === "darwin" && app.isPackaged && app.isInApplicationsFolder(),
  // Test builds only: HERMES_UPDATE_FEED points the check to another feed. The new app must still carry the same signature.
  feedBase: process.env.HERMES_UPDATE_FEED || UPDATE_FEED_BASE,
  log: updateLog,
});
/** "Restart to Update": the normal quit sequence runs first, then Squirrel.Mac installs and opens the new version. */
let installUpdateOnQuit = false;
const restartToUpdate = (): void => {
  if (updater.state.phase !== "ready") return;
  installUpdateOnQuit = true; app.quit();
};
const checkForUpdatesFromMenu = async (): Promise<void> => {
  const answer = updateCheckDialog(await updater.check());
  const options: Electron.MessageBoxOptions = { type: "info", title: "Hermes", message: answer.message, detail: answer.detail, buttons: answer.buttons, defaultId: 0, cancelId: answer.buttons.length - 1, noLink: true };
  const parent = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : undefined;
  const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  if (answer.restartButton !== undefined && response === answer.restartButton) restartToUpdate();
};
/** macOS app menu: Electron's default menus, with the update item under "About Hermes". */
const installAppMenu = (): void => {
  if (process.platform !== "darwin") return;
  const item = updateMenuItem(updater.state);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [
      { role: "about" },
      { label: item.label, enabled: item.enabled, click: () => { if (item.action === "restart") restartToUpdate(); else void checkForUpdatesFromMenu(); } },
      { type: "separator" }, { role: "services" },
      { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" },
      { type: "separator" }, { role: "quit" },
    ] },
    { role: "fileMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
  ]));
};
// The install could not start: quit normally. The staged update installs at the next quit.
autoUpdater.on("error", error => {
  if (!installUpdateOnQuit || shutdownPhase !== "done") return;
  updateLog(`install failed: ${error?.message ?? String(error)}`);
  app.quit();
});
/** Notices already shown in this run, by version and kind: each shows once. */
const shownUpdateNotices = new Set<string>();
// Keep the last notification referenced: an unreferenced one can be collected and lose its click handler.
let updateNotification: Notification | undefined;
updater.onChange(state => {
  if (!app.isReady()) return;
  installAppMenu();
  // Title-bar "Update ready · Restart" (docs/desktop-auto-update.md).
  const ready = updateReadyVersion(state);
  if (tabs && tabs.updateReady !== ready) { tabs.updateReady = ready; tabs.publish(); }
  // Dock icon progress bar while the update downloads.
  if (mainWindow && !mainWindow.isDestroyed()) {
    const value = downloadPercent(state);
    mainWindow.setProgressBar(state.phase === "downloading" ? (value ?? 0) / 100 : state.phase === "preparing" ? 1 : -1);
  }
  const notice = updateNotice(state);
  if (notice && !shownUpdateNotices.has(notice.key) && Notification.isSupported()) {
    shownUpdateNotices.add(notice.key);
    updateNotification = new Notification({ title: notice.title, body: notice.body, silent: !notice.restart });
    if (notice.restart) updateNotification.on("click", restartToUpdate);
    updateNotification.show();
  }
});

const focusSessionLink = (url: string): void => {
  if (!url.startsWith("hermesapp:") || shutdownPhase !== "running") return;
  service.openSessionLink(url);
  if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
  else if (app.isReady()) createMainWindow();
};

// System notifications for Session events while the app runs (docs/desktop-notifications.md).
/** Reads the full projection (with open pages) at most every 250 ms, outside the publish path. */
function scheduleSessionNotices(): void {
  if (sessionNoticeTimer) return;
  sessionNoticeTimer = setTimeout(() => {
    sessionNoticeTimer = undefined;
    if (shutdownPhase !== "running" || !app.isReady()) return;
    const snapshot = service.snapshot(), notices = sessionNotices.observe(snapshot, Date.now() / 1000);
    if (!notices.length || !Notification.isSupported()) return;
    const focused = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused() && !mainWindow.isMinimized();
    const shown = tabs?.shownThreadIds() ?? [], several = (snapshot.connections?.length ?? 0) > 1;
    for (const notice of notices) {
      if (!showsNotice(notice, focused, shown)) continue;
      const channel = snapshot.channels.find(c => c.id === snapshot.threads.find(t => t.id === notice.threadId)?.channelId);
      const item = new Notification({ title: notice.title, body: notice.body, ...(several && channel?.connectionName ? { subtitle: channel.connectionName } : {}) });
      item.on("click", () => { try { focusSessionLink(service.sessionLink(notice.threadId)); } catch { /* The Session is gone. */ } });
      item.on("close", () => shownSessionNotices.delete(notice.key));
      shownSessionNotices.set(notice.key, item);
      if (shownSessionNotices.size > 50) shownSessionNotices.delete(shownSessionNotices.keys().next().value!);
      item.show();
    }
  }, 250);
}
const ownsInstance = app.requestSingleInstanceLock();
if (!ownsInstance) app.quit();
app.on("open-url", (event, url) => { event.preventDefault(); if (ownsInstance) focusSessionLink(url); });
app.on("second-instance", (_event, argv) => { const url = argv.find(value => value.startsWith("hermesapp:")); if (url) focusSessionLink(url); });
app.whenReady().then(async () => {
  if (!ownsInstance) return;
  // Media preview files of an earlier run (crash or forced quit). Only the instance that owns the app clears them.
  void clearMediaCache(mediaCacheFolder());
  // Installed applications only; do not change OS associations in development.
  if (app.isPackaged) app.setAsDefaultProtocolClient("hermesapp");
  registerDesktopApi();
  installAppMenu();
  updater.start();
  void appIcon.load();
  mcpHost.start();
  powerMonitor.on("resume", () => { void service.resumeConnection(); updater.resumed(); });
  // Phone hold: each server learns whether the user is at this Mac (docs/desktop-notifications.md § Phone hold).
  // The lock event comes before the system idle state reads "locked", so the events set flags of their own.
  let suspended = false, locked = false;
  const presence = new PresenceReporter(active => { void service.reportPresence(active); });
  const checkPresence = () => { if (shutdownPhase === "running") presence.update({ idleState: locked ? "locked" : powerMonitor.getSystemIdleState(ACTIVE_IDLE_SECONDS), suspended }, Date.now() / 1000); };
  powerMonitor.on("suspend", () => { suspended = true; checkPresence(); });
  powerMonitor.on("resume", () => { suspended = false; checkPresence(); });
  powerMonitor.on("lock-screen", () => { locked = true; checkPresence(); });
  powerMonitor.on("unlock-screen", () => { locked = false; checkPresence(); });
  setInterval(checkPresence, PRESENCE_CHECK_SECONDS * 1000).unref();
  createMainWindow();
  browserControl = new DesktopBrowserControl({
    accounts: () => service.browserAccounts(),
    tabs: () => [...(tabs?.tabs.values() ?? [])],
    // A focused separate browser window counts as the user's current Session.
    activeTabId: () => browser?.focusedPane() ?? tabs?.activeTabId,
    windowFocused: () => !!browser?.focusedPane() || !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused() && !mainWindow.isMinimized(),
    channels: () => new Map(service.snapshot(undefined, false).threads.map(thread => [thread.id, thread.channelId] as const)),
    ensureTab: async threadId => {
      if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
      try { if (!tabs) throw new Error('Window unavailable'); return tabs.ensureSessionTab(threadId); }
      catch { throw new BrowserControlError('not_ready', 'This conversation is not open on the computer yet. Try again in a moment.'); }
    },
    execute: (tabId, command, signal) => {
      if (!browser) throw new BrowserControlError('not_ready', 'Hermes is starting on the computer. Try again in a moment.');
      if (command.action === MAC_ACTION || command.action === MCP_ACTION) throw new BrowserControlError('failed', 'Not a browser action.');
      return browser.command(tabId, command.action, command.args, signal, command.timeoutMs);
    },
    mac: macDriver,
    mcp: mcpHost,
    deviceName: hostname(),
  });
  await service.initialize();
  const url = process.argv.find(value => value.startsWith("hermesapp:"));
  if (url) focusSessionLink(url);
  app.on("activate", () => { if (shutdownPhase === "running" && BrowserWindow.getAllWindows().length === 0) createMainWindow(); });
});

// Graceful shutdown. Every quit request (Cmd+Q, the app menu, macOS logout or restart) runs one ordered
// sequence, and only then lets Electron quit. Electron's own window closing on quit is not used: any window
// whose close is refused cancels it, which left the app running without windows.
type ShutdownPhase = "running" | "stopping" | "done";
let shutdownPhase: ShutdownPhase = "running";
let lastShutdown: ShutdownRecord[] = [];
const gracefulShutdown = async (): Promise<void> => {
  lastShutdown = await runShutdown([
    // 1. No new work: Agent browser and Mac control stop taking commands; no new sends start.
    { name: "stop-intake", timeoutMs: 1_000, run: () => { browserControl?.close(); macDriver.close(); mcpHost.close(); } },
    // 2. Sends already in progress may finish; queued draft, outbox and credential writes complete.
    { name: "settle-and-save", timeoutMs: 4_000, run: () => service.prepareShutdown(3_000) },
    // 3. Windows close the normal way: helper windows first, then the main window (its tabs and pages).
    { name: "close-windows", timeoutMs: 4_000, run: async () => {
      allowUnloadDuringQuit();
      const helpers = BrowserWindow.getAllWindows().filter(window => window !== mainWindow);
      const forced = await closeWindows(helpers, 1_500);
      return [...forced, ...await closeWindows(mainWindow ? [mainWindow] : [], 2_000)];
    } },
    // 4. Server connections close and their WebSocket close handshakes finish.
    { name: "close-connections", timeoutMs: 1_500, run: async () => { service.close(); return { clean: await socketsClosed(1_000) }; } },
  ]);
};
app.on("before-quit", event => {
  if (shutdownPhase === "done") return;
  event.preventDefault();
  if (shutdownPhase === "stopping") return;
  shutdownPhase = "stopping";
  void gracefulShutdown().finally(() => {
    // Developer log only (main-process stdout): step, time and outcome; no user content.
    console.log("[shutdown] " + JSON.stringify(lastShutdown));
    shutdownPhase = "done";
    // Squirrel.Mac closes what is left, installs the new version and opens it.
    if (installUpdateOnQuit && updater.quitAndInstall()) return;
    app.quit();
  });
});
// Safety net only: the sequence above has already closed these.
app.on("will-quit", () => { updater.dispose(); browserControl?.close(); macDriver.close(); mcpHost.close(); service.close(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin" && shutdownPhase === "running") app.quit(); });
