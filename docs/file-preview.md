# In-app file preview

Status: candidate on branch `feat/file-preview`. Not yet released.

## Requirement

Confirmed (Jamie, 2026-10-07): common content opens in the app with one tap. This covers Markdown, HTML, text, PDF, images, video, audio and web links. Unsupported formats say so plainly and offer Save or Open externally where the platform has them.

## Mobile

Session attachments and Channel Files use one viewer, `FilePreview` (`apps/mobile/src/FilePreview.tsx`). `previewKind()` (`apps/mobile/src/filePreviewKind.ts`) chooses the viewer from the file name, then the MIME type. A declared PDF must carry the `%PDF-` signature.

| Type | Viewer |
| --- | --- |
| Image | Zoomable image (unchanged) |
| PDF | iOS WKWebView. Android: "not available on this device yet". |
| Word/Excel/PowerPoint/Pages/Numbers/Keynote/RTF | iOS WKWebView (Quick Look renderer). Android: not available. |
| Markdown | Rendered with the message renderer up to 200 KB; larger files show as text. |
| Text, code, CSV, JSON, YAML, logs, SVG source | Selectable monospace text; the first 1 MiB is shown. |
| HTML | WebView with scripts on, opaque origin, no file access, private storage. Web links open in the in-app browser. |
| Video, audio | `expo-video` native controls. Playback pauses when the page loses focus or the app goes to the background. |

- One tap downloads a non-image attachment and opens it. Earlier, the first tap only downloaded the file. A download that finishes after the user left the page does not open a viewer.
- The viewer works on a private cache copy that keeps the original extension (AVPlayer and WKWebView need it). The copy is deleted when the viewer closes.
- Channel Files previews every supported type up to the 10 MiB transfer limit (earlier: images and 64 KiB text only).
- `http`/`https` links in messages, articles and HTML previews open in the in-app browser (`expo-web-browser`, SFSafariViewController on iOS). Other schemes still use the system handler. New dependency: `expo-web-browser ~57.0.3` (part of Expo Go).

## Desktop

The right-side browser previews attachments through the private `hermes-preview:` scheme.

- PDF: the built-in viewer may load `chrome://resources` scripts, styles, images and fonts, but only for requests from its own frame. Earlier, these requests were blocked and the pane stayed grey.
- Markdown: rendered with the chat message renderer (`MessageContent`), so a Markdown file looks like a reply: GFM tables (same scrollable table layout), task lists, KaTeX formulas, code blocks and Mermaid diagrams. See "Desktop Markdown preview with the reply renderer" below.
- Video (MP4/M4V/MOV/WebM/Ogg) and audio (MP3/M4A/AAC/WAV/FLAC/Ogg/Opus): served with media MIME types and opened in Chromium's media page. The scheme has the `stream` privilege and answers `Range` requests, so seeking works.
- Images, text, HTML and web links: unchanged.

## Gallery: swipe between attachments (2026-10-13)

Request (Jamie): image and attachment previews on phone and desktop are a continuous sliding view, so the user can switch between files easily.

### Phone

- Tapping a message attachment opens a horizontal gallery. It holds every available attachment of the Thread in timeline order and starts at the tapped file. A swipe moves one file. The header shows the file name and a counter (`3 / 7`).
- Every file type uses the same `FilePreview` page as before. Only the current page and its neighbours are mounted. Each page copies its file to a private cache file and deletes the copy when the page leaves.
- A zoomed image keeps the swipe for panning. Zoom out to move to the next file.
- Video and audio pause when their page is no longer the current page.
- Downloads: one store per Thread page (`apps/mobile/src/attachmentFiles.ts`) serves message thumbnails and the gallery, so a file downloads once. A page that opens shows a spinner while its file downloads. A failed page says so and retries on tap.
- Behaviour change: a tap on a non-image file opens the viewer at once with a spinner. Earlier, the viewer opened only after the download finished.
- Unsent composer images open in the same gallery, in composer order.

### Desktop

- Preview on a message attachment opens the right-side browser with a gallery page (`hermes-preview://<host>/__hermes_gallery__`). It holds every available attachment of the open Session in message order and starts at the chosen file. Files above the 10 MiB preview limit are left out.
- Move with a two-finger horizontal swipe (scroll snap, one file per swipe), the ← and → keys, or the side buttons. The counter is at the bottom. The browser title shows the current file name.
- Images, video and audio are shown directly. Other files load the single-file preview (`/__hermes_item__/<index>/<name>`) in a frame, so PDF, Markdown, text and HTML look the same as before. HTML runs in a sandboxed frame without the preview origin.
- Only the current slide and its neighbours hold content, so a file downloads only when its slide comes near. Downloaded files stay in memory up to 64 MiB for each gallery (least recently used first out). Media pauses when its slide leaves.
- Gallery page CSP: `default-src 'none'`, a fresh nonce for its own script and style, `img-src`/`media-src`/`frame-src 'self'`, no network access.
- A Session with one attachment and the new-chat composer still use the single-file preview.

### Verification

- Phone: TypeScript check passes. Mobile tests: 194 pass, 0 fail, 1 skipped (a Chromium article test that needs `HERMES_TEST_CHROME`). New `tests/attachment-gallery.test.mjs` covers the order, duplicates, unavailable files and page index. iOS and Android exports pass.
- Desktop: `HERMES_TEST_CHROME=/usr/bin/google-chrome HERMES_TEST_ELECTRON=1 npm run desktop:check` passes 196/196 with 0 skipped. The new Electron/Xvfb test `tests/attachment-gallery-native.test.mjs` clicks Preview in a Session with 7 files across two messages. It checks the start slide, the title and counter, that only neighbours download, the sandboxed HTML slide, the → key, a trackpad horizontal scroll over a text frame, a rendered PDF slide, Markdown with a sibling image, video and audio metadata, media pause on leave, reload, and resize. The existing sidebar test now opens its single-file previews directly, because Preview in a message with several files opens the gallery.
- Not yet done: iPhone and Mac checks on the real devices.

Release v0.1.79 (2026-10-13, authorized by Jamie: "合并发布"): `main` fast-forwarded `6c061ba..bfe60e6`, tag `v0.1.79`, tag run 38398865964 succeeded (196 tests, 148 pass, 0 fail, 48 skipped; audit 0). Release `Hermes-0.1.79-macOS-arm64.zip`: checksum OK, Info.plist 0.1.79; ASAR `dist/main/index.cjs`, `dist/preload/index.cjs`, `dist/renderer/index.js`, `dist/renderer/styles.css` byte-identical to the local build. Expo: runtime checkout at `bfe60e6`, `hermes-app-expo.service` restarted (PID 14073 → 210935); public iOS and Android manifests 200, SDK 57.0.0, launch assets 200, marker `Tap to try again` present on both. Gateway PID 3564617 and plugin hash unchanged. Rollback: `v0.1.78` / `6c061ba`. iPhone and Mac checks still open.

## Agent web pages: HTML attachments open as a site (2026-10-28)

Jamie confirmed (2026-10-28): an HTML file that the Agent delivers opens as a web page with its images and videos, on desktop and phone, without any server setting.

- Server (plugin 0.2.51): at delivery the plugin copies the page and the files it links by relative path inside its own folder to `/media/<id>/site/<page>`. The attachment metadata carries `site_path` (relative path only).
- Client: `packages/client/src/attachmentPages.ts` validates `site_path` (this attachment, one `.html`/`.htm` page) and joins it to the connection's own server address. No `HERMES_APP_PUBLIC_BASE_URL` is needed.
- Desktop card: Preview opens the page in the sidebar browser, Open externally opens it in the default browser, and the link reads "View page". Save still saves the HTML file. The gallery leaves pages out.
- Phone row: "Web page. Tap to open in your browser"; a tap opens the page in the system browser. The gallery leaves pages out.
- Verified: shared unit tests; desktop Linux/Xvfb Electron test with a local server (sidebar loads the page and its relative image, system browser gets the page link, no bare file download). Mac and iPhone acceptance pending.
- Released 2026-10-28: desktop [v0.1.115](https://github.com/changx/hermes-app/releases/tag/v0.1.115) (workflow `40672197063`: 257 tests, 198 pass, 0 fail, 59 skipped on the runner; audit 0; `valid on disk`, `Authority=Developer ID Application: Nan Zhang (4R5932XFRV)`, `The validate action worked!`, `source=Notarized Developer ID`). The downloaded zip passed `sha256sum -c`, Info.plist 0.1.115, and its 9 ASAR `dist` code files equal the candidate build. Phone: Expo restart 03:27:11 PDT; the public iOS and Android bundles (SDK 57) went from 0 to 1 for the new row text and the new source comment. Gateway unchanged (PID 3302268). Candidate gate: client-check, mobile tsc/test/exports passed; desktop 254/257, the 3 failures are known flakes that fail at the same rate on origin/main (3 runs each). Mac and iPhone acceptance pending.

## Not included

- PDF and Office rendering on Android.
- Desktop in-app preview above 10 MiB, except video and audio (see "Large video and audio on desktop" below). Attachments can be up to 100 MiB ([Attachment size](attachment-size.md)); larger files use Save or Open on desktop. On the phone they download to a file and video/audio/images/PDF open; text above 10 MiB shows a too-large notice.
- Archive browsing and editing.
- Desktop Channel Files (the desktop has no Channel Files page).

## Verification

- Mobile: TypeScript check; 123 tests pass, 0 fail, including `tests/file-preview-kind.test.mjs`. iOS and Android exports pass.
- Desktop: `HERMES_TEST_CHROME=/usr/bin/google-chrome HERMES_TEST_ELECTRON=1 npm run desktop:check` passes 103/103 with 0 skipped. The Electron/Xvfb test checks a rendered PDF page (attachment and `https`), rendered Markdown without scripts, H.264 video metadata and a seek through `Range`, and WAV audio metadata. Without the PDF fix, the test fails at "PDF page rendered".
- Not yet done: iPhone check of each type; Mac check of the installed app. Linux Electron results do not prove macOS behaviour.

## Desktop fix: compressed attachment downloads (2026-10-08)

- Symptom (Jamie, desktop 0.1.48): Preview of `REPORT.md` on the `hermes-jamie.tuly.space` connection showed "The file could not be previewed." Save and Open externally used the same download.
- Cause: Cloudflare compresses text replies on that zone (`content-encoding: br`) and removes `Content-Length`. The desktop transport refused any download without `Content-Length` ("Attachment size is unsupported."). This affected every compressible type (Markdown, text, HTML, JSON, CSV …), on every desktop action. Images and video are not compressed, so they worked. The dev zone `agent.tuly.space` does not compress, so dev checks did not show it.
- Fix (`apps/desktop/src/main/transport.ts`): the download asks for `Accept-Encoding: identity`. If a proxy still compresses, the decoded body is read with a 10 MiB bound, and `Content-Length` is compared only for an uncompressed reply. Preview, image thumbnails, Save and Open externally compare the bytes with the attachment's authoritative size.
- Proof: the real client path (desktop transport + `LivePageClient` + `previewResponse`) against the `jamie` connection fails with the old code ("Attachment size is unsupported.") and renders `REPORT.md` (11,592 bytes) with the fix. New transport test covers br without `Content-Length`, gzip, plain, and a decoded body above 10 MiB.
- Not changed: SVG still opens as "cannot be previewed" (security decision). Mobile has the same strict `Content-Length` check in `apps/mobile/src/transport.ts`; on a compressing zone, mobile downloads of text files fail in the same way. A server-side alternative for both clients is `Cache-Control: no-transform` on attachment replies in the plugin.

Release v0.1.49 (2026-10-08, authorized by Jamie: "merge and redeploy"): `main` fast-forwarded `59d42fe..2ab4d64`, tag `v0.1.49`, tag run 37761812840 succeeded. Release `Hermes-0.1.49-macOS-arm64.zip`: checksum OK, Info.plist 0.1.49, arm64; ASAR `dist/main/index.cjs`, `dist/preload/index.cjs`, `dist/renderer/index.js`, `dist/renderer/styles.css` byte-identical to the local build. `desktop:check` before release: 137/137. Previous release for rollback: `v0.1.48`. macOS check still open.

## Desktop Markdown preview with the reply renderer (2026-10-08)

Request (Jamie): Markdown attachments must look like reply text, including tables and other advanced formats.

- The `hermes-preview:` page for a Markdown file is a small HTML page. It holds the file text in a JSON script element and loads the app's own `markdown-preview.js`, which renders `MessageContent` (the reply renderer) with the reply styles (`styles.css`) and KaTeX CSS/fonts.
- The app files come from `dist/renderer` through a fixed path, `/__hermes_preview__/`. Only `markdown-preview.js`, `styles.css`, `katex.css` and `fonts/KaTeX_*.woff2` are served. Attachment names cannot contain `/`, so the path never names an attachment.
- Security: CSP `default-src 'none'`, `script-src` with a fresh nonce for each page, no `unsafe-eval`, no network access (`connect-src` unset), `base-uri 'none'`. Raw HTML in the file is skipped. The JSON is escaped so file text cannot close the script element. The page has no app API.
- Difference from replies: a preview shows images. Web images and plain file names of image attachments in the same Session (PNG, JPEG, GIF, WebP) are allowed; replies still show `[Image: …]`.
- Files above 1 MiB show as plain text. If the script cannot run, the source text appears after 1.5 s.
- Replies: the app page did not load KaTeX CSS, so formulas in replies had no KaTeX layout. `katex.css` and the woff2 fonts are now part of the renderer build and loaded by `index.html`.
- A Mermaid diagram scales to the full width, as in replies. Headings: see "Document typography" below.

Verification: `desktop:check` (Chromium + Electron/Xvfb) 137/137. The Electron test opens a Markdown attachment with a table, inline and display formulas, a Mermaid diagram, a JS code block, a task list, a sibling image, `<script>` and an `onerror` image. It checks the reply table layout, KaTeX CSS and font loaded, the diagram SVG, the image, that only the app script exists, no injected code ran, no horizontal overflow, and that the page cannot fetch other app files. It also checks that a formula in a chat reply uses KaTeX CSS. Jamie's real `REPORT.md` renders through the same component (14 headings, 1 table with 8 rows, 11 lists). macOS visual check is still open.

Release v0.1.50 (2026-10-08, authorized by Jamie: "合并发布"): `main` fast-forwarded `26c544d..2012436`, tag `v0.1.50`, tag run 37766563230 succeeded. Release `Hermes-0.1.50-macOS-arm64.zip`: checksum OK, Info.plist 0.1.50; ASAR main, preload, renderer `index.js`/`index.html`/`styles.css`/`katex.css`/`markdown-preview.js` byte-identical to the local build; 20 KaTeX fonts included. Desktop-only: Expo, plugin and Gateway not touched. Rollback: `v0.1.49`. macOS visual check still open.

## Desktop Markdown preview: document typography (2026-10-26)

Report (Jamie): Markdown file previews on desktop render badly.

Cause: the preview page loads the app's `styles.css`. That file resets `h1`–`h3` to the body size with no margin (app chrome) and uses the compact chat-reply rules. Measured in Chromium before the fix: H1, H2, H3 and H4 all 16 px like the body; H1–H3 margin 0; blockquote with no rule or colour (only a 40 px indent); default inset `hr`; table cells with 2 px side padding and equal fixed-width columns; code at body size.

Fix (desktop only, scoped to `main.markdown-preview`; chat replies do not change):

- Headings: H1 1.85em, H2 1.45em (both with a bottom rule), H3 1.2em, H4 1.05em, H5 1em, H6 0.9em muted; weight 650; margin 1.6em above, 0.6em below.
- Body: line height 1.65; blocks 1em apart; list items 0.3em apart; task lists without bullets.
- Blockquote: 4 px left rule, muted text. `hr`: one 1 px line.
- Tables: columns size to the content (`table-layout: auto`), cells 6 px × 13 px, light header and striped rows. GFM column alignment is kept. The table still scrolls inside its region.
- Code: inline and block code at 0.875em; blocks have 14 × 16 px padding.
- Page: maximum width 880 px; side padding `clamp(16px, 4vw, 32px)`.

Verification: `tests/browser-sidebar-native.test.mjs` now checks H1 > H2 > body size and the blockquote rule (it checked body-size headings before). Computed styles in Chromium at 720 px after the fix: H1 29.6 px, H2 23.2 px, H3 19.2 px, H4 16.8 px, body 16 px, code 14 px, blockquote rule 4 px, cells 6 × 13 px.

## Desktop Mermaid diagrams (2026-10-26)

Report (Jamie): Mermaid diagrams in the Markdown preview are broken. The same renderer draws diagrams in chat replies, so replies had the same faults.

Causes, measured in Chromium with the old code:

- The diagram sanitizer removed Mermaid's `<style>` element and every `style` attribute. Flowchart, state, ER and gantt shapes fell back to black fills (13 black shapes in one flowchart); edges had no stroke.
- The sanitizer removed `refX`, `refY`, `markerWidth`, `markerHeight`, `orient` and `marker-end="url(#…)"`, so arrowheads were lost or misplaced.
- With `max-width` removed, `width="100%"` stretched every diagram to the pane width: `graph TD; A-->B` became 630 × 1159 px.
- The diagram sat inside a `pre.code-block` (grey background, monospace, `white-space: pre`). Labels measured in one font were drawn in another and spilled out of their nodes.

Fix (`apps/desktop/src/renderer/message-content.tsx`, `mermaid-engine.ts`, `styles.css`):

- The app page CSP is `style-src 'self'`, which blocks `<style>` and `style` attributes in markup. Mermaid's CSS is now applied as an adopted stylesheet (`CSSStyleSheet.replaceSync`), and each `style` attribute through `element.style.cssText`. CSSOM changes are not blocked by `style-src`. The CSS loses `@import`, `url()`, `expression(` and backslash escapes. The sheet is removed when the diagram unmounts. Rules are scoped by Mermaid to the diagram id.
- Mermaid measures labels while it renders, before its blocked `<style>` can apply. The diagram renders once to get its CSS, adopts it, and renders again with the same id. Without this, a cylinder label in a flowchart was shifted by half its width.
- Marker geometry attributes are allowed. `marker-start`/`marker-end` keep only `url(#id)`.
- Mermaid uses the app font for measuring and display.
- A Mermaid block is no longer wrapped in `pre.code-block`.

Verification: new `tests/mermaid-diagram.test.mjs` renders flowchart, sequence, small graph and state diagrams in Chromium under the app CSP. It checks no black shapes, labels inside their shapes, edge lines with arrowheads, natural size and no code-block wrapper. It fails on the old code and passes on the new code. The Electron preview test also checks the natural size and no black shapes. A manual check of flowchart, sequence, class, state, ER, pie and gantt diagrams, with and without the strict CSP, found no black shapes and no labels outside their shapes. `desktop:check`: 256/256.

Release v0.1.112 (2026-10-26, authorized by Jamie: "合并发布"), covering "document typography" and "Mermaid diagrams" above: `main` fast-forwarded `0306f4c..27506ba`, tag `v0.1.112`, tag run 40424174443 succeeded (256 tests, 198 pass, 0 fail, 58 skipped; audit 0). Release `Hermes-0.1.112-macOS-arm64.zip`: checksum OK, Info.plist 0.1.112; the 9 ASAR `dist/` `.js`/`.cjs`/`.css` files are byte-identical to the local build. Desktop only: Expo, plugin and Gateway not touched. Rollback: `v0.1.111`. Mac visual check of Markdown and Mermaid previews still open.

## Large video and audio on desktop (2026-12-08)

Report (Jamie): files above 10 MB cannot be previewed on desktop. Videos above 10 MB are common.

Cause: the desktop preview downloaded the whole file into main-process memory and served it from there. `MAX_PREVIEW_BYTES` (10 MiB) bounded that memory. When attachments went to 100 MiB, the preview limit stayed at 10 MiB for every type. The phone was not affected: it plays video and audio from a downloaded file.

Change (desktop only; plugin and server unchanged):

- Video and audio above 10 MiB, up to the 2 GiB attachment limit, stream into a private cache file (`MediaFile`, `apps/desktop/src/main/media-file.ts`). The folder is `<temp>/Hermes/preview-media`.
- The `hermes-preview:` page reads the cache file with `Range` while the download continues. A read of bytes that have not arrived waits for them. Playback starts when the start of the file is on disk (MP4 with `moov` first). Seeking forward waits for that part. The video's own progress bar shows the downloaded part.
- Single-file preview, the gallery and local files in the new-chat composer use it. A local file plays in place and is never deleted.
- Closing or replacing a preview stops its download and deletes its cache file. The gallery keeps at most 4 media cache files (least recently used go first). At start, the app deletes cache files that an earlier run left behind.
- Text, Markdown, HTML, PDF and images keep the 10 MiB in-memory limit. Files of these types above 10 MiB still use Save or Open externally.

Verification:

- `tests/media-file.test.mjs`: reads during the download, `Range` and 416, closing stops the download and deletes the file, a failed or short download fails its reads, local files stay, size rule (video/audio up to 2 GiB, other types up to 10 MiB), old cache files are removed.
- `tests/large-media-preview-native.test.mjs` (Electron/Xvfb): a 12 MiB MP4 single preview gets its metadata before the download ends, plays and seeks. It is not read into memory. The gallery shows it as a slide and still leaves out an 11 MiB PDF. Replacing and closing the preview delete the cache file. The test fails on the old code.
- Not yet done: Mac check with a real large video. Linux Electron results do not prove macOS behaviour.

Release desktop v0.1.163 (2026-12-10, Jamie: "合并发布"): commits `c5b760c` (automation settings conversation), `46a27af` (suggested reply on a second connection), `d5fbb3a` (large video and audio preview); release commit `8811c2f`, tag `v0.1.163`, built on the Mac mini. Mac mini check: 286 pass, 0 fail, 75 skipped. `npm audit`: 0 vulnerabilities. `spctl`: `source=Notarized Developer ID`. GitHub Release v0.1.163 has the DMG and its `.sha256`. The update feed for 0.1.162 offers 0.1.163 (`sha256 1193ab77…`, 134,302,507 bytes); the feed for 0.1.163 answers 204; the zip answers 206 for a range request. Expo restarted for the shared client change (PID 2861191 → 64622); public iOS and Android manifests 200, SDK 58.0.0, both bundles 200 and contain the new `adoptThread` call in `automationEditor`. Plugin and Gateway unchanged. Not yet checked on a Mac.

## Chromium reads the file (2026-12-31)

Status: candidate (branch `jamie/preview-zoom-stream`, plugin branch `jamie/attachment-ranges`), not released.

Request (Jamie): image previews zoom. Videos play online. The preview must not add size limits of its own; it should use Chromium's own abilities. The Markdown preview stays as it is.

Cause of the old limits: the plugin sent attachments without byte ranges, so the desktop read each file whole. Images, PDF and text were held in memory (10 MiB limit). Video and audio streamed into a cache file in order (2 GiB limit, the upload limit), so a seek forward waited for the download. A 2.2 GB Agent video (2,218,341,395 bytes) could not be previewed at all.

Change:

- Plugin (`hermes-app-plugin` `docs/attachment-ranges.md`): attachment downloads use aiohttp `web.FileResponse` (Range, If-Range, HEAD, ETag, sendfile); capability `attachment_ranges`.
- Shared client: `HermesClient.attachmentRange(threadId, id, range, signal)` and `supportsAttachmentRanges`; `HttpTransport.downloadRange`. The stream has no overall deadline; the caller ends it with its signal. Live page clients forward it.
- Desktop main process: with `attachment_ranges`, a preview is a `StreamedPreview` (`src/main/streamed-preview.ts`). Each `hermes-preview:` request passes Chromium's `Range` to the server and streams the reply (`transport.ts downloadRange`; only the wait for headers has a 30 s deadline). When Chromium cancels a request (seek, slide change, close), the server request ends. Closing the preview ends every open request.
  - Video and audio of any size play at once and seek to any point.
  - PDF, images and text of any size open in Chromium's own viewers. Text (`.txt`, `.log`, code, CSS, JS, large Markdown) now uses Chromium's plain text view instead of the app's text page.
  - Markdown up to 1 MiB (`MARKDOWN_RENDER_LIMIT`) still uses the reply renderer; only this type is read whole. A larger Markdown file opens as plain text, because the renderer would be too slow.
  - The gallery holds every available attachment of the Session; the 10 MiB exclusion is gone.
  - No cache file is written and no file is held in memory.
- Local files of the new-chat composer use the same `StreamedPreview`, read in place from disk with ranges. Pasted bytes stay in memory; their 10 MiB preview check is removed.
- Zoom: Electron turns pinch zoom off. Every browser tab now sets `setVisualZoomLevelLimits(1, 5)` on `dom-ready` (the call waits for a renderer, so it is made for each page). Trackpad pinch zooms images, PDF, gallery slides and web pages as in Chrome; a new page opens at 1×.
- A server without `attachment_ranges` keeps the old behaviour (in memory up to 10 MiB; video and audio up to 2 GiB through the cache file).
- Unchanged: message image thumbnails (data URLs up to 10 MiB), the 100 MB request body limit of Cloudflare for uploads and pasted files.

Verification:

- `tests/streamed-preview.test.mjs`: Range pass-through for a 3 GiB file, 416, invalid ranges, types (Chromium text view, PDF CSP, resources keep their types, no read for unsupported types), Markdown read once, cancel and `dispose` abort the source, wrong length and 404 refused.
- `tests/transport.test.mjs`: `downloadRange` passes one Range, streams 200/206/416, refuses compressed replies and several ranges, and ends the server response on abort.
- `tests/browser-sidebar.test.mjs`: with ranges a 2,218,341,395-byte video and a 50 MiB PDF preview and enter the gallery; without ranges both stay out.
- `tests/media-file.test.mjs`: a local 11 MiB video and an 11 MiB text file stream from disk; the user file stays.
- `tests/range-preview-native.test.mjs` (Electron/Xvfb): a 12 MiB video gets metadata while its last MiB is held, plays and seeks; a gallery of 5 slides includes an 11 MiB PDF (rendered) and a 13 MB log (Chromium text view); Markdown renders a table and a sibling image; pinch zoom (CDP `Input.synthesizePinchGesture`) enlarges a gallery image and a single image above 2×; closing ends all streams; no cache file. Without the `dom-ready` zoom limit the test fails.
- Not yet done: a real 2.2 GB video on a Mac through `agent.tuly.space` or `hermes-space.tuly.space`, and trackpad pinch on a Mac. Linux Electron results do not prove macOS behaviour.

## Message images from server thumbnails

Problem: a message image showed in a fixed 260 px-high box on the desktop and in a 62×62 tile on the phone. Both downloaded the original, so images above 10 MiB showed only the file face.

Server (hermes-app-plugin, capability `attachment_thumbnails`):

- `GET /v1/threads/{id}/attachments/{aid}/thumbnail?edge=1536|256` returns a WebP. Its long edge is at most `edge` px, it is upright by EXIF orientation, and it is never enlarged.
- The server makes it once, in a resource-limited subprocess, and caches it. Details: `docs/attachment-thumbnails.md` in the plugin repo.

Clients, when the server has the capability:

- Desktop: every message image uses the 1536 px thumbnail, whatever its size.
  - The image keeps its aspect ratio, up to the column width (768 px) and 480 px high, never enlarged (`.attachment-image` in `styles.css`).
  - A click opens the original in the zoomable preview.
  - Animated GIF/WebP up to 10 MiB still use the original, so they keep their animation. Larger ones show the first frame.
  - Code: `serverThumbnailImage` / `showsOriginalImage` (`shared/attachment-input.ts`), `projectAttachment` (`main/connection-service.ts`), `renderer/attachment-thumbnail.tsx`.
- Phone: the tile uses the 256 px thumbnail (`AttachmentFiles.thumbnail`, `apps/mobile/src/attachmentFiles.ts`). The original downloads only when the gallery opens it.
- Shared client: `HermesClient.thumbnail` / `thumbnailFile` with an `edge` argument (default 1536), and `supportsAttachmentThumbnails`.
- If the thumbnail fails (415/503), the card shows the file face.
- Old servers keep the old behaviour: the original up to 10 MiB.

Tests:

- `apps/desktop/tests/range-preview-native.test.mjs` (real Electron):
  - a 1536×1024 thumbnail fills the 520 px test column at 3:2;
  - a portrait one is 480 px high;
  - no attachment is read whole.
- `apps/mobile/tests/attachment-size.test.mjs`: one 256 px request for a 300 MiB HEIC, no original download, cache files removed on dispose, old-server fallback.


## Release record (2026-12-31)

- Plugin v0.2.82 (tag `v0.2.82`, commit `9006260`; features `aa8383d` byte ranges, `d733526` thumbnails). It is installed in `~/.hermes/plugin-releases/hermes-app/current`, which emma, hermes-app-dev, jamie, nan, space and wangyu link to. The release dir equals `git archive v0.2.82` (only `README.txt` differs). The startup recovery probe returned `ok` for all six profiles. **Active only after the Gateway restart.**
- App `changx/hermes-app` v0.1.181 (tag `v0.1.181`, commit `68b8272`; features `9bb393f`, `e983bf8`; `01f04c8` fix(deps): ws 7.5.16/8.23.4 and the glob override 15.0.21 for the advisories published 2026-12-30/31).
  - Desktop: built on the Mac mini. App and DMG signed (Developer ID), notarized (DMG submission `b9659c33-d0cb-4057-bb9b-3ea4b6d3a1df` Accepted), stapled, `spctl` `source=Notarized Developer ID`. All 13 `App code SHA-256` lines match a local build of the tag. Update feed: 0.1.180 gets the 0.1.181 zip (sha256 `19f00c8b…`), 0.1.181 gets 204.
  - Expo: PID 3763533 → 4092320; public iOS/Android bundles `/thumbnail?edge=` 0 → 1 and `supportsAttachmentThumbnails` 0 → 9.
  - iOS (TestFlight build 4, runtime `cb58c70b…`): signed update `af60eeb8-aad2-4045-8278-da916aff40c1` (no new TestFlight build). It also ships `9bb393f`.
- Clients use Range and thumbnails only when the server reports `attachment_ranges` / `attachment_thumbnails`. Until the restart they keep the old behaviour.
- Rollback: plugin `current` → `releases/0.2.81` and a Gateway restart; App `git revert e983bf8 9bb393f`, Expo restart; iOS `publish.mjs rollback --platform ios --runtime cb58c70b01e88555c25e32b4a948a27c975fa102 --to f53899ab-d2c9-4430-b7db-b65eb358a64c`; desktop: release a higher version.
- Open: a check of the live server after the restart (the 2.2 GB video and a real HEIC); Mac and iPhone visual check.

## Fixes after v0.1.181 (2026-12-31)

### Load error over a playing video

Problem: the single-file preview of a video showed "The page could not be loaded. Check the address or reload." in the browser toolbar, while the video loaded and played under it.

Cause: Chromium hands a video or audio URL to its own player and drops the first navigation stream (the request without `Range`). Electron then rejects `loadURL` with `ERR_FAILED` (-2), but no `did-fail-load` fires. `BrowserSidebar.navigate` showed every `loadURL` rejection as an error.

Fix: a `loadURL` rejection is an error only when the page did not commit the URL. A committed page reports real failures through `did-fail-load` (unchanged; `ERR_ABORTED` stays ignored).

Proof:
- Real Electron, real `HermesClient` and desktop transport, against the public space server (`hermes-space.tuly.space`, the 2,218,341,395-byte MP4):
  - v0.1.181 code: the video plays and seeks to 2200 s, and the toolbar shows the error.
  - Fixed code: the same run shows no error.
- `range-preview-native.test.mjs` now checks that there is no toolbar error over the playing video (it fails on v0.1.181 with this text). It also checks that a refused connection still shows the error.

### Hidden video kept playing muted

Problem: when the browser went out of view (another Session in front), a preview video was muted but kept playing.

Fix: out of view, the tab pauses video and audio in every frame and is muted. A video in Picture in Picture keeps playing with sound. Back in view, the tab is unmuted and paused media stays paused. See [desktop-browser-tabs.md](desktop-browser-tabs.md).

Test: `range-preview-native.test.mjs` (real Electron):
- out of view, the video is paused and muted (the old mute-only code times out here);
- back in view, it is unmuted and still paused;
- in Picture in Picture, out of view, it keeps playing and is not muted.


Release record: desktop v0.1.182 (tag `v0.1.182`, commit `1a0be39`; fix `112a11c`), built on the Mac mini. App and DMG are Developer ID signed and notarized (DMG submission `84f0bed1-8eea-4444-8357-69f729e6aab6` Accepted), stapled, `spctl` `source=Notarized Developer ID`. All 13 `App code SHA-256` lines match a local build of the tag. The update feed gives 0.1.181 the 0.1.182 zip (sha256 `741b3fd3…`); 0.1.182 gets 204. No plugin, Expo or iOS change. Rollback: release a higher version with `git revert 112a11c`. Open: Mac check by Jamie.
