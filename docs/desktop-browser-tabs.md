# Desktop browser: tabs in a Session's browser

Status: released in desktop v0.1.179 (2026-12-29). macOS acceptance on Jamie's Mac is pending.

## Confirmed requirement (Jamie, 2026-12-29)

- One Session's built-in browser can have several tabs.

## Behavior

- Each Session still has one browser (in the sidebar or in its separate window, see [desktop-browser-window.md](desktop-browser-window.md)). The browser now has a row of tabs above the toolbar. The row shows even with one tab.
- Each tab is its own page with its own history, address, loading state, errors, downloads notice and Agent state. All tabs of a Session use the same login partition (per Project, see [desktop-browser-control.md](desktop-browser-control.md) §8).
- A browser has at most 20 tabs (`MAX_BROWSER_TABS`). Each tab is a separate page process. At the limit, a new tab is not opened and the browser shows: "This browser has 20 tabs. Close a tab to open another."
- Only the front tab shows. Tabs behind it keep their live page (no reload) and keep playing sound while their browser shows. When the browser goes out of view (another Session in front, or the browser closed in the sidebar), each tab pauses its video and audio (in every frame) and is muted. A tab with a video in Picture in Picture is not paused and not muted. Back in view, the tab is unmuted; paused media stays paused until the user plays it (`BrowserSidebar.audible`, 2026-12-31). Before, hidden tabs were only muted and kept playing.

Where an address opens:

| Source | Opens in |
|---|---|
| Address field, Back/Forward/Reload | The front tab |
| `+` button, Cmd/Ctrl+T in a separate window | A new blank tab at the end; the address field takes the typing |
| A page link with `target=_blank`, `window.open()` without window features | A new tab right after its opener. It keeps `window.opener` (for `window.open`). It comes to the front only when its opener is the front tab |
| A link in the conversation, web search (Shift+Cmd+E, page menu), a published HTML attachment | A new tab after the front tab; the front tab itself when it is blank |
| Attachment previews (file, gallery, local file in New chat) | The preview tab: the tab that shows the last preview. Without one, the blank front tab or a new tab. A preview tab that navigates to a web page stops being the preview tab |
| Cmd+click (Ctrl+click on Linux) on a page link | The system browser (unchanged) |
| Sign-in popups (`window.open` with window features) | A real child window (unchanged) |
| Hermes `desktop_browser_navigate` | Hermes's tab (below) |

Closing:
- The `×` on a tab closes that tab. The right neighbour comes to the front (the left one for the last tab). Closing the last tab closes the browser.
- In a separate window, Cmd/Ctrl+W closes the front tab; with one tab left, it closes the window. Ctrl+Tab / Ctrl+Shift+Tab show the next / previous tab. These keys act only in the separate window; in the main window the workspace shortcuts keep their meaning.
- The sidebar's close button, the browser button in the main window's tab bar and closing a separate window close the browser with all its tabs.

## Hermes (Agent control)

- Hermes works on the front tab of the Session's browser.
- While Hermes holds control (its action is running, the user took over, Hermes waits for the user, or less than 20 s after its last action), it stays on its tab. The user can show another tab; Hermes continues in the background tab. A background tab keeps a real page size, so snapshots, clicks and screenshots work.
- A click by Hermes that opens a new tab moves Hermes to that tab. The click result then has `new_tab: true`, `tabs` (the tab count) and the new tab's `url` and `title`. The new tab comes to the front only when its opener was the front tab.
- `desktop_browser_handoff` brings Hermes's tab to the front, because the user must act there.
- The tab strip marks the tab Hermes uses (pulsing dot), a tab where the user took over (grey dot) and a tab where Hermes waits (dot). The Stop / Let Hermes continue / Done bar shows for the front tab.
- When Hermes's tab closes, its next action uses the front tab.
- Hermes has no tools to list, switch or close tabs. The plugin and its tool schemas do not change.

## Implementation

| Location | Content |
|---|---|
| `apps/desktop/src/main/browser-sidebar.ts` | `SessionBrowser` (one per Session tab: its tabs, front tab, Hermes's tab, separate window); `Page` (one tab); `tab()` actions; new tabs from `setWindowOpenHandler` with `createWindow`, which adopts the page into a `WebContentsView` with the same preload and security settings |
| `apps/desktop/src/main/index.ts` | `desktop:browser-tab` (`new`, `select`, `close`, `next`, `previous`), also allowed for a separate browser window; conversation links and published pages open with `newTab` |
| `apps/desktop/src/shared/desktop-api.ts`, `src/preload/index.ts` | `DesktopBrowserState.tabs` / `activeTab`, `browserTab()` |
| `apps/desktop/src/renderer/browser-sidebar.tsx`, `styles.css` | Tab strip in the sidebar and in the separate window |

Fix found on the way: a `WebContentsView` that is hidden before it gets its first size keeps a 0×0 page until it is shown (Electron 44, checked with a probe). A new tab now gets its size before it is hidden. Without this, a background tab had no layout and Hermes's snapshot missed its text.

## Verification (Linux/Xvfb)

- New `tests/browser-tabs-native.test.mjs`:
  - Production main process, preloads and renderers: `+` opens a blank tab with the address field focused; the address opens in the new tab; clicking a tab shows it with its live page (no reload); a real click on a `target=_blank` link opens a new tab after its opener without a new window; the tab `×` closes the front tab and shows its neighbour; invalid tab requests are refused; at most 20 tabs, with the message; switching to a separate window moves every tab without a reload; Ctrl+Tab, Ctrl+T and Ctrl+W act on the window's tabs only and open no chat tab; Ctrl+W on the last tab closes the window and the conversation stays; closing the browser releases every tab.
  - Production browser executor: Hermes acts on the front tab; it stays on its tab when the user shows another tab, and the background tab keeps a real size; a click that opens a new tab moves Hermes there (`new_tab: true`) without taking the front; the next snapshot reads the new tab with its layout; handoff brings Hermes's tab to the front; takeover and resume on that tab; after its tab closes, Hermes uses the front tab.
- `browser-sidebar-native.test.mjs` updated to the new rules: a preview after browsing opens a new tab and the web page keeps its tab; a conversation link and `window.open` open new tabs (`window.opener` kept). All other checks unchanged.
- Not verified: macOS look and pointer feel, trackpad scrolling of a long tab row.

## Release v0.1.179 (2026-12-29, authorized by Jamie: "合并发布")

- Commits: `9c1f4c6` (feature), `f161044` (dependency fix), `5354436` (version). Tag `v0.1.179`.
- Tag `v0.1.178` (`18d0c28`) was pushed but has no release: the release script stopped at `npm audit` on a new moderate advisory for `minimatch` 11.0.10 (GHSA-p9q2-3w37-w9wr; build-time only, via `@electron/packager` → `@electron/asar`). `f161044` updates the lockfile to `minimatch` 11.0.31; `npm audit` then reports 0 vulnerabilities. The published tag was not moved.
- Mac mini (`scripts/macmini-desktop-release.sh v0.1.179`): `desktop:check` 396 tests, 313 pass, 0 fail, 83 skipped. Developer ID signed, notarized and stapled; `spctl` accepts the DMG and the app ("Notarized Developer ID"). SHA-256 of DMG and update zip checked.
- GitHub Release `v0.1.179` has only the DMG and its `.sha256`. Releases kept: v0.1.179 and v0.1.177. The update feed answers 0.1.177 with 0.1.179 (200) and 0.1.179 with 204.
- No mobile, plugin, Expo or Gateway change.
- Pending: tabs on Jamie's Mac (look, pointer feel, Hermes in a background tab).
