import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = new URL('..', import.meta.url).pathname;
const compiled = await build({ stdin: { resolveDir: root, loader: 'ts', contents: `export * from './src/main/media-file'; export { localPreview } from './src/main/local-preview';` }, bundle: true, format: 'cjs', platform: 'node', external: ['electron'], write: false });
const mod = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(name => name === 'electron' ? { app: { getPath: () => tmpdir() } } : require(name), mod, mod.exports);
const { MediaFile, previewableSize, streamedMedia, clearMediaCache, localPreview } = mod.exports;

const MiB = 1024 * 1024;
const content = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
/** Polls until `check` is true (no fixed sleeps: the full suite runs under load). */
const until = async (check, label) => { const end = Date.now() + 5000; while (Date.now() < end) { if (await check()) return; await tick(); } throw new Error('Timed out: ' + label); };
const started = state => until(() => !!state.step, 'download started');
const empty = folder => until(async () => (await readdir(folder)).filter(name => name.endsWith('.media')).length === 0, 'cache file deleted');
const settled = async promise => { let done = false; promise.then(() => { done = true; }, () => { done = true; }); await tick(); return done; };

/** A controllable download: `step(n)` writes the next n bytes and reports them, like the desktop transport. */
function slowFetch() {
  const state = { written: 0, signal: undefined, finish: undefined, fail: undefined, destination: undefined };
  state.fetch = (destination, signal, progress) => new Promise((resolve, reject) => {
    state.destination = destination; state.signal = signal;
    signal.addEventListener('abort', () => reject(new Error('aborted')));
    state.step = async n => {
      const handle = await open(destination, state.written ? 'r+' : 'wx');
      await handle.write(content.subarray(state.written, state.written + n), 0, n, state.written); await handle.close();
      state.written += n; progress(state.written);
    };
    state.finish = () => resolve(state.written);
    state.fail = async () => { await rm(destination, { force: true }); reject(new Error('network')); };
  });
  return state;
}

test('preview size rule: video and audio up to 2 GiB, other files up to 10 MiB', () => {
  assert.equal(previewableSize('clip.mp4', 'video/mp4', 50 * MiB), true);
  assert.equal(previewableSize('talk.m4a', undefined, 500 * MiB), true);
  assert.equal(previewableSize('movie', 'video/webm', 2048 * MiB), true);
  assert.equal(previewableSize('movie.mp4', 'video/mp4', 2048 * MiB + 1), false);
  assert.equal(previewableSize('notes.md', 'text/markdown', 10 * MiB), true);
  assert.equal(previewableSize('notes.md', 'text/markdown', 10 * MiB + 1), false);
  assert.equal(previewableSize('doc.pdf', 'application/pdf', 11 * MiB), false);
  assert.equal(previewableSize('x.mp4', 'video/mp4', 0), false);
  assert.equal(streamedMedia('a.mov', ''), true); assert.equal(streamedMedia('a.bin', 'audio/mpeg'), true); assert.equal(streamedMedia('a.png', 'image/png'), false);
});

test('a streamed download answers reads while it arrives, then Range reads anywhere', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'hermes-media-'));
  try {
    const download = slowFetch();
    const file = MediaFile.download('clip.mp4', 'video/mp4', content.length, folder, download.fetch);
    await started(download); await download.step(100);
    // A read of bytes that have arrived does not wait for the rest.
    const head = file.response('bytes=0-49');
    assert.equal(head.status, 206); assert.equal(head.headers.get('content-range'), 'bytes 0-49/1000'); assert.equal(head.headers.get('content-length'), '50');
    assert.equal(head.headers.get('content-type'), 'video/mp4'); assert.equal(head.headers.get('accept-ranges'), 'bytes');
    assert.deepEqual(Buffer.from(await head.arrayBuffer()), content.subarray(0, 50));
    // A seek past the downloaded part waits for those bytes.
    const tail = file.response('bytes=900-').arrayBuffer();
    assert.equal(await settled(tail), false, 'waits for bytes 900-999');
    await download.step(500); assert.equal(await settled(tail), false);
    await download.step(400); download.finish();
    assert.deepEqual(Buffer.from(await tail), content.subarray(900));
    const full = file.response(null);
    assert.equal(full.status, 200); assert.equal(full.headers.get('content-length'), '1000');
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), content);
    assert.equal(file.response('bytes=1000-').status, 416);
    // Closing the preview deletes the cache file.
    file.dispose(); await empty(folder);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('closing a preview stops its download and ends waiting reads; a failed download fails its reads', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'hermes-media-'));
  try {
    const download = slowFetch();
    const file = MediaFile.download('clip.webm', 'video/webm', content.length, folder, download.fetch);
    await started(download); await download.step(10);
    const waiting = file.response('bytes=500-599').arrayBuffer();
    file.dispose();
    await assert.rejects(waiting);
    assert.equal(download.signal.aborted, true, 'the download is aborted');
    await empty(folder);

    const broken = slowFetch();
    const other = MediaFile.download('tone.wav', 'audio/wav', content.length, folder, broken.fetch);
    await started(broken); await broken.step(10);
    const read = other.response('bytes=100-199').arrayBuffer();
    await broken.fail();
    await assert.rejects(read);
    other.dispose();

    // A short download (size differs from the attachment) fails too.
    const short = slowFetch();
    const third = MediaFile.download('a.mp3', 'audio/mpeg', content.length, folder, short.fetch);
    await started(short); await short.step(10); short.finish();
    await assert.rejects(third.response('bytes=500-').arrayBuffer());
    third.dispose();
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('a local file of any size and type streams from disk in place and is never deleted', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'hermes-media-'));
  try {
    const video = join(folder, 'holiday.mp4'), text = join(folder, 'big.txt');
    const bytes = Buffer.alloc(11 * MiB, 7); bytes.write('ftyp', 4);
    await writeFile(video, bytes); await writeFile(text, bytes);
    const file = await localPreview(video);
    assert.equal(file.size, bytes.length);
    const part = await file.response(false, 'bytes=4-7');
    assert.equal(part.status, 206); assert.equal(part.headers.get('content-type'), 'video/mp4'); assert.equal(part.headers.get('content-range'), `bytes 4-7/${bytes.length}`);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), Buffer.from('ftyp'));
    file.dispose(); await tick();
    assert.equal((await readFile(video)).length, bytes.length, 'the user file stays');
    // Text above the old 10 MiB limit opens in Chromium's own text view.
    const large = await localPreview(text), whole = await large.response(false, null);
    assert.equal(whole.headers.get('content-type'), 'text/plain; charset=utf-8'); assert.equal((await whole.arrayBuffer()).byteLength, bytes.length);
    // Leftover cache files of an earlier run go; other files stay.
    await writeFile(join(folder, 'old.media'), 'x');
    await clearMediaCache(folder);
    assert.deepEqual((await readdir(folder)).sort(), ['big.txt', 'holiday.mp4']);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
