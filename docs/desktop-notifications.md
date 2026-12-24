# Desktop notifications (Mac app)

Status: candidate on branch `feat/desktop-notifications`. Not released.
Related: [iOS push](push-notifications.md) (same events and sentences), [push design](push-notification-design.md).

## What the user gets

- While the Mac app runs (window closed is fine; the app must not be quit), macOS shows a system
  notification when:
  - a task in any Session completes, or an automation delivers a result;
  - an open Session page gets an approval request, a question, or a vault prompt (save login,
    verification code);
  - a task on an open Session page fails.
- Title: the Session title. Text: the same generic sentence as the phone ("Your task is
  complete." and so on). No message text is shown. With more than one connection, the
  connection name is the subtitle.
- The Session that is on screen in the focused window (the active tab, or the side chat in front
  of its right column) gives no notification. Every other Session does, approvals included. When
  the app is in the background or minimized, every event notifies.
- A click opens that Session (showing its connection's group first) and brings the window to the
  front.
- The user turns notifications off in macOS System Settings › Notifications › Hermes.

## Decision (Jamie, 2026-12-19)

Local notifications from the live data the Mac app already receives ("做 1"). No APNs for macOS:
it would need a macOS provisioning profile in the Developer ID build. Limit accepted: a quit app
gets nothing.

## Phone hold (2026-12-19)

Decision (Jamie): while he is at the Mac, the phone does not ring for what the Mac already shows; when he has
walked away (Mac still online), the phone does.

- "At the Mac" = the Mac app runs, macOS had keyboard or pointer input in the last 2 minutes (any app counts),
  the screen is not locked and the system is not asleep (`apps/desktop/src/main/presence.ts`, Electron
  `powerMonitor.getSystemIdleState(120)` plus the lock/suspend events).
- The app reports this to every connected server whose capabilities include `push_presence`
  (`PUT /v1/push/presence`): every 30 s while present, at once when it changes. The server keeps a report
  for 90 s, so a quit app, a lost network or a sleeping Mac ends presence by itself.
- While some Mac of the profile is present, the server holds each phone notification for 2 minutes. Reading
  the result (on any device) or answering the approval/question cancels it; otherwise it goes to the phone.
  Failures always reach the phone after the hold. With no Mac present, the phone rings at once (unchanged).
- Server side: plugin `docs/push.md` § Desktop presence.
- This replaces the earlier rule "no cross-device notification suppression" for this one case.

## How it works

`apps/desktop/src/main/session-notifications.ts` (pure, node-tested) compares snapshots:

| Event | Source | Coverage |
|---|---|---|
| complete / result | directory row: `resultVersion` grows and `completedUnread` is true (`origin: automation` → result) | every Session of every connection |
| approval / input | open page `interactions` (approval / clarify) and `vaultPrompts`, new IDs | open Session pages only |
| failed | open page message with `processing` or `receiptState` `failed`, created in the last 15 min | open Session pages only |

- Nothing notifies for state that exists when the app starts, when a page opens, or when a
  Session first appears with an old last message (catalogue pages, reconnects). A new automation
  Session whose last message is newer than the app start does notify.
- Bridged Sessions (`external`) do not notify, as on the phone.
- `index.ts` reads the full projection at most every 250 ms after a publish (off the publish path),
  applies the foreground rule with `TabManager.shownThreadIds()`, and opens the Session with the
  existing session-link path (`focusSessionLink`).
- Approvals in a Session that is not open in a tab are not covered: the directory carries no
  pending-approval flag. The phone's APNs notification covers that case.

## Verification so far

- `tests/session-notifications.test.mjs`: 5 tests (result versions, first read silent, new
  automation Session, bridged Sessions, page baseline, failures window, foreground rule, wiring).
- Not yet verified: real notifications on Jamie's Mac (banner, click target, focused-tab silence).

## Release record: desktop v0.1.168 (2026-12-19)

- Commit `1af4e73` (feature) + `2e41431` (version bump), tag `v0.1.168`, pushed atomically with `main`.
- Mac mini build (`scripts/macmini-desktop-release.sh`, one run): `Authority=Developer ID Application: Nan Zhang (4R5932XFRV)`, `The validate action worked!`, `source=Notarized Developer ID`, DMG notarization `Accepted` (`b12d01dd-60f7-4a33-80f0-a4248f4216ca`). GitHub Release has the DMG and `.sha256` (checksum OK); the update zip is on the in-app update feed.
- All 12 `App code SHA-256` lines match a local `npm run build` of the tag; `dist/main/index.cjs` contains the notification sentences and `shownThreadIds`.
- Candidate gate: `session-notifications.test.mjs` 5/5; full `desktop:check` with Chrome + Electron: the failures (7 Chromium, `native-tabs` "full history" timeout, once `page-menu-native` "Cmd+G wraps") also occur on `origin/main` under the same load; both Electron files passed 3/3 alone on the candidate and on `origin/main`. `npm audit` 0.
- No mobile change: no Expo restart and no iOS update.
- Rollback: release a higher version with `git revert 1af4e73` (the update feed does not downgrade).
- Open: notification banner, click target and focused-tab silence on Jamie's Mac.

## Release record: desktop v0.1.171 + plugin 0.2.81 (2026-12-23)

- Plugin `v0.2.81` (`3f6d1a3`, feature `d34a097`): presence registry in memory (no schema change), `PUT /v1/push/presence`, phone hold of 2 min. `current` -> `releases/0.2.81`; the release directory equals `git archive v0.2.81` except `README.txt`. Tag `v0.2.80` (`b0442a3`) was missing and is now pushed. P1: base and candidate both 42 failures, none only on the candidate.
- Desktop: feature `6ab91b7`, `fix(deps)` `e3f7d76` (es-toolkit 1.54.0, parse5 8.1.1; the nested katex fix that needs mermaid 13 was left out), bump `517b571`, tag `v0.1.171`, pushed atomically with `main`.
- Mac mini build: the first run stopped after the app notarization with `HTTPClientError.connectTimeout`; the rerun of the same tag passed. 311 pass / 0 fail, audit 0, `Authority=Developer ID Application: Nan Zhang (4R5932XFRV)`, `The validate action worked!`, `source=Notarized Developer ID`, DMG notarization `Accepted` (`b9f8247b-3465-47b1-8b8a-5551766cd629`). GitHub Release has the DMG and `.sha256` (checksum OK).
- All 12 `App code SHA-256` lines match a local `npm run build` of the tag; `dist/main/index.cjs` contains `push/presence`.
- Candidate gate `dp2`: client, mobile tsc/test, both exports OK; `desktop:check` failures are 7 Chromium + Electron `native-tabs`, a subset of the `origin/main` baseline set.
- Mobile: `packages/client` gained only the presence call, which mobile does not use.
- Rollback: plugin `current` -> `releases/0.2.80` and restart; desktop: release a higher version with `git revert 6ab91b7`.
- Open: Gateway restart to load 0.2.81; then check on Jamie's Mac and iPhone that a push waits 2 min while he is active and comes at once when the Mac is locked.
