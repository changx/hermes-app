import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';

// docs/file-preview.md, "Chromium reads the file": the preview passes Range through and streams the body.
const require = createRequire(import.meta.url);
const root = new URL('..', import.meta.url).pathname;
const compiled = await build({ stdin: { resolveDir: root, loader: 'ts', contents: `export { StreamedPreview } from './src/main/streamed-preview';` }, bundle: true, format: 'cjs', platform: 'node', write: false });
const mod = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(require, mod, mod.exports);
const { StreamedPreview } = mod.exports;

/** A fake server that answers one Range of `bytes` and records each request. */
function source(bytes, options = {}) {
  const calls = [];
  const fetch = async (range, signal) => {
    const call = { range, signal, cancelled: false }; calls.push(call);
    if (options.status) return { status: options.status, body: null };
    const match = /^bytes=(\d*)-(\d*)$/.exec(range ?? '');
    let start = 0, end = bytes.length - 1, status = 200;
    if (match) {
      if (match[1]) { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); } else start = bytes.length - Number(match[2]);
      if (start >= bytes.length) return { status: 416, contentRange: `bytes */${bytes.length}`, body: null };
      status = 206;
    }
    const part = bytes.subarray(start, end + 1);
    let sent = false;
    const body = new ReadableStream({
      pull: controller => { if (options.hold && sent) return new Promise(() => {}); sent = true; controller.enqueue(options.hold ? part.subarray(0, 8) : part); if (!options.hold) controller.close(); },
      cancel: () => { call.cancelled = true; },
    });
    return { status, contentLength: String(options.length ?? part.length), ...(status === 206 ? { contentRange: `bytes ${start}-${end}/${bytes.length}` } : {}), body };
  };
  return { calls, fetch };
}
const data = size => new Uint8Array(Array.from({ length: size }, (_, i) => i % 251));

test('video of any size passes its Range to the source and streams the reply', async () => {
  const bytes = data(5000), server = source(bytes);
  // Far above the old 2 GiB cache limit: only the size the server reports matters.
  const big = new StreamedPreview('film.mp4', 'video/mp4', 3 * 1024 ** 3, server.fetch);
  const head = await big.response(false, 'bytes=0-99');
  assert.equal(head.status, 206); assert.equal(head.headers.get('content-type'), 'video/mp4');
  assert.equal(head.headers.get('content-range'), 'bytes 0-99/5000'); assert.equal(head.headers.get('content-length'), '100');
  assert.equal(head.headers.get('accept-ranges'), 'bytes'); assert.equal(head.headers.get('cache-control'), 'no-store');
  assert.deepEqual(new Uint8Array(await head.arrayBuffer()), bytes.subarray(0, 100));
  const file = new StreamedPreview('film.mp4', 'video/mp4', bytes.length, server.fetch);
  const tail = await file.response(false, 'bytes=4990-');
  assert.deepEqual(new Uint8Array(await tail.arrayBuffer()), bytes.subarray(4990));
  const beyond = await file.response(false, 'bytes=9000-');
  assert.equal(beyond.status, 416); assert.equal(beyond.headers.get('content-range'), 'bytes */5000');
  // A malformed or multi-part Range asks for the whole file instead.
  assert.equal((await file.response(false, 'bytes=1-2,5-6')).status, 200);
  assert.deepEqual(server.calls.map(call => call.range), ['bytes=0-99', 'bytes=4990-', 'bytes=9000-', undefined]);
});

test('Chromium cancelling a request (seek, close) stops the source; dispose ends every open request', async () => {
  const server = source(data(4096), { hold: true });
  const file = new StreamedPreview('film.webm', 'video/webm', 4096, server.fetch);
  const first = await file.response(false, 'bytes=0-');
  const reader = first.body.getReader();
  assert.equal((await reader.read()).value.byteLength, 8);
  await reader.cancel();
  assert.equal(server.calls[0].signal.aborted, true); assert.equal(server.calls[0].cancelled, true);
  const second = await file.response(false, 'bytes=2048-');
  second.body.getReader().read().catch(() => {});
  file.dispose();
  assert.equal(server.calls[1].signal.aborted, true);
  await assert.rejects(file.response(false, 'bytes=0-'), /closed/);
});

test('types: Chromium views for PDF, images and text of any size; Markdown keeps the reply renderer', async () => {
  const text = new TextEncoder().encode('# Title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
  const md = source(text), file = new StreamedPreview('notes.md', 'text/markdown', text.length, md.fetch);
  const page = await file.response(false, null);
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(await page.text(), /markdown-root/);
  await (await file.response(false, null)).text();
  assert.equal(md.calls.length, 1, 'the Markdown source is read once');
  // Above the renderer limit a Markdown file opens as streamed plain text.
  const large = source(data(10)), bigMd = new StreamedPreview('big.md', 'text/markdown', 2 * 1024 * 1024, large.fetch);
  assert.equal((await bigMd.response(false, 'bytes=0-')).headers.get('content-type'), 'text/plain; charset=utf-8');
  for (const [name, mime, type] of [['log.txt', 'text/plain', 'text/plain; charset=utf-8'], ['app.js', 'text/javascript', 'text/plain; charset=utf-8'], ['scan.pdf', 'application/pdf', 'application/pdf'], ['photo.jpg', 'image/jpeg', 'image/jpeg']]) {
    const server = source(data(64)), item = new StreamedPreview(name, mime, 64, server.fetch);
    const reply = await item.response(false, null);
    assert.equal(reply.headers.get('content-type'), type, name);
    if (mime === 'application/pdf') assert.match(reply.headers.get('content-security-policy'), /chrome-extension:/);
  }
  // A page's resources keep their own types.
  const css = new StreamedPreview('style.css', 'text/css', 64, source(data(64)).fetch);
  assert.equal((await css.response(true, null)).headers.get('content-type'), 'text/css; charset=utf-8');
  // A type Chromium cannot show reads nothing.
  const zip = source(data(64)), archive = new StreamedPreview('files.zip', 'application/zip', 64, zip.fetch);
  assert.match(await (await archive.response(false, null)).text(), /cannot be previewed/);
  assert.equal(zip.calls.length, 0);
});

test('a reply that does not match the attachment is refused', async () => {
  const wrong = new StreamedPreview('film.mp4', 'video/mp4', 100, source(data(64), { length: 64 }).fetch);
  await assert.rejects(wrong.response(false, null), /unavailable/);
  const missing = new StreamedPreview('film.mp4', 'video/mp4', 100, source(data(64), { status: 404 }).fetch);
  await assert.rejects(missing.response(false, 'bytes=0-'), /unavailable/);
  assert.throws(() => new StreamedPreview('empty.mp4', 'video/mp4', 0, source(data(1)).fetch));
});
