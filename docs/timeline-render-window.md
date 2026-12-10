# Timeline render window

## Problem

Jamie reported that a large Session is slow to open: Thread `th_30c62ed899d446c4aac41413` on the `space` connection ("自动处理 · ACE & Frank").

Measured on this host, 2026-12-10:

- Server: `GET …/messages?full=true` returns 498 messages in 0.09 s (902 KB, 118 KB gzip). `latest=true&limit=50` takes 0.02 s. Loading is not the cause.
- Desktop renderer, the same 498 real rows in headless Chrome (`DesktopShellView`, production React): mounting all rows blocks the main thread for 0.95–1.0 s (one long task, 11,757 DOM nodes). Mounting the latest 50 rows takes about 30 ms.
- Mobile: since [m1-history-scrollview.md](m1-history-scrollview.md), `ChatTimeline` mounts every row in one ScrollView. No long-history measurement was done then. Mounting cost grows with the row count in the same way.

The cost is in mounting rows (Markdown, tool rows), not in the data. Paged server loading does not fix it, so the complete history load ([full-history-loading.md](full-history-loading.md)) stays.

## Behavior

- The client still reads the complete history with one `full=true` request. The live refresh rules do not change.
- A Session page mounts only the latest 60 rows (`INITIAL_ROWS`) when it opens.
- When the reader comes within two viewport heights of the top (`NEAR_TOP_VIEWPORTS`), the page mounts the next 40 earlier rows (`MORE_ROWS`). The rows already shown do not move. There is no button, no pull-to-load and no loading text.
- A page shorter than its viewport mounts earlier rows until it fills or all rows are mounted.
- Mounted rows stay mounted for the life of the page. New rows at the end do not move the start.
- A search result or source link that opens an earlier message mounts that message with 10 rows above it (`TARGET_CONTEXT_ROWS`), then scrolls to it as before.
- Desktop find in page (Cmd+F) searches the mounted text. Opening find mounts all rows of the page first.
- A Session with 60 rows or fewer is unchanged.

Shared helpers: `packages/client/src/timelineWindow.ts`. Desktop: `apps/desktop/src/renderer/timeline-window.ts` (find in page) and `Timeline` in `shell.tsx`. Mobile: `ChatTimeline.tsx`.

## Keeping the reading position

- Desktop: the existing prepend correction in `Timeline` adds the height change to `scrollTop` when rows are added above the reader. It now runs when the first mounted row changes or when the first row of the data changes. The second case keeps the earlier behavior for history that arrives above the reader.
- Mobile: the ScrollView uses the native `maintainVisibleContentPosition` (`minIndexForVisible: 0`) once the page has unmounted rows. It stays on for the life of the page, so the last batch is also kept in place. A Session with 60 rows or fewer does not use it.

## Measurements after the change

Same 498 real rows, headless Chrome on this host (about 2x slower than an M4 Mac in [desktop-scroll-main-process.md](desktop-scroll-main-process.md)):

| | Before | After |
| --- | --- | --- |
| Open: first frame | 950–1016 ms | 50–73 ms |
| Open: DOM nodes | 11,757 | 505 |
| Append one live row | 6–10 ms | 4–21 ms |

Mounting a batch of 60 of these rows while scrolling up took 70–285 ms on this host. The rows are long (about 800 px each), so a batch covers a long scroll distance. The batch is now 40 rows and starts two viewports before the top, so the pause is shorter and comes before the reader reaches the top.

## Verification

- Desktop `tests/timeline-render-window.test.mjs`: helper rules; real Chromium with 300 rows: latest rows only, follow at the end, mount near the top with the reading row in place (< 2 px), all rows at the top, short Session, reopen, find mounts all rows, early search result mounted and visible. The browser test fails on the previous `shell.tsx`.
- Desktop `tests/full-history-loading.test.mjs`: history that arrives above the reader keeps the reading row in place, and the earlier rows wait until the reader scrolls up. The test page now declares `utf-8`. Without it, Chrome on this host misreads the bundle and the test fails on `main` too.
- Mobile `tests/session-entry-composer.test.mjs`: latest rows only, `maintainVisibleContentPosition`, no mount far from the top, new row at the end, batches near the top up to the first row, fill of a short page, short Session, source target. Both tests fail on the previous `ChatTimeline.tsx`.

Not verified: scrolling feel and position keeping on a real iPhone and Mac, keyboard behavior while rows mount, and Android `maintainVisibleContentPosition`.
