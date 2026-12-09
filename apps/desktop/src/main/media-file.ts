import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { MAX_FILE_ATTACHMENT_BYTES, MAX_PREVIEW_BYTES } from '../shared/attachment-input';
import { byteRange, previewMime } from '../shared/browser-policy';

/**
 * A video or audio preview served from a file on disk (docs/file-preview.md, "Large video and audio").
 * A downloaded attachment streams into a private cache file; reads of bytes that have not arrived yet
 * wait for them, so playback starts while the download continues and seeking uses Range requests.
 * A local file (new-chat composer) is read in place and is never deleted.
 */
export class MediaFile {
  private received: number;
  private failure?: Error;
  private finished: boolean;
  private waiters = new Set<() => void>();
  private abort?: AbortController;
  private disposed = false;
  private constructor(readonly name: string, readonly mime: string, readonly size: number, readonly path: string, private readonly owned: boolean, received: number) {
    this.received = received; this.finished = received === size;
  }

  /** A file that is already complete on disk; it stays where it is. */
  static local(name: string, mime: string, size: number, path: string): MediaFile { return new MediaFile(name, mime, size, path, false, size); }

  /**
   * Starts `fetch` into a new file in `folder` and returns at once. `fetch` streams to the given path and
   * reports bytes written; it must remove the file on failure. The file is deleted by `dispose`.
   */
  static download(name: string, mime: string, size: number, folder: string,
    fetch: (destination: string, signal: AbortSignal, onProgress: (written: number) => void) => Promise<number>): MediaFile {
    const file = new MediaFile(name, mime, size, join(folder, `${randomUUID()}.media`), true, 0);
    const abort = file.abort = new AbortController();
    void (async () => {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const written = await fetch(file.path, abort.signal, value => { if (value > file.received) { file.received = Math.min(value, size); file.wake(); } });
      if (written !== size) throw new Error('The attachment is incomplete.');
      file.received = size; file.finished = true; file.wake();
    })().catch(error => { file.failure = error instanceof Error ? error : new Error('Download failed'); file.wake(); });
    return file;
  }

  /** Bytes on disk now; reads beyond them wait. */
  get available(): number { return this.received; }
  get complete(): boolean { return this.finished; }

  private wake(): void { const waiting = [...this.waiters]; this.waiters.clear(); for (const resume of waiting) resume(); }
  /** Resolves when byte `offset` is on disk, or the file is complete; rejects when the download failed or the preview closed. */
  private async reach(offset: number): Promise<void> {
    while (this.received <= offset && !this.finished) {
      if (this.failure) throw this.failure;
      if (this.disposed) throw new Error('Preview closed');
      await new Promise<void>(resume => this.waiters.add(resume));
    }
    if (this.disposed) throw new Error('Preview closed');
  }

  /** The `hermes-preview:` reply: the whole file, or one `Range`. The body streams from disk as bytes arrive. */
  response(range?: string | null): Response {
    const type = previewMime(this.name, this.mime);
    const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' };
    const part = byteRange(range, this.size);
    if (range && !part) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${this.size}` } });
    const start = part?.start ?? 0, end = part?.end ?? this.size - 1;
    headers['Content-Length'] = String(end - start + 1);
    if (part) headers['Content-Range'] = `bytes ${start}-${end}/${this.size}`;
    let position = start, handle: Awaited<ReturnType<typeof open>> | undefined;
    const close = async () => { const current = handle; handle = undefined; await current?.close().catch(() => {}); };
    const body = new ReadableStream<Uint8Array>({
      pull: async controller => {
        try {
          if (position > end) { await close(); controller.close(); return; }
          await this.reach(position);
          handle ??= await open(this.path, 'r');
          const length = Math.min(256 * 1024, end + 1 - position, this.received - position);
          const chunk = new Uint8Array(length);
          const { bytesRead } = await handle.read(chunk, 0, length, position);
          if (!bytesRead) throw new Error('The preview file ended early.');
          position += bytesRead;
          controller.enqueue(bytesRead === length ? chunk : chunk.slice(0, bytesRead));
        } catch (error) { await close(); controller.error(error); }
      },
      cancel: close,
    });
    return new Response(body, { status: part ? 206 : 200, headers });
  }

  /** Stops the download and deletes a downloaded file. Waiting reads end with an error. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.abort?.abort(); this.wake();
    if (this.owned) void rm(this.path, { force: true }).catch(() => {});
  }
}

/** Video and audio stream from disk; other files stay in memory with the 10 MiB preview limit. */
export function streamedMedia(name: string, mime: string): boolean {
  const type = previewMime(name, mime);
  return type.startsWith('video/') || type.startsWith('audio/');
}

/** In-memory files up to MAX_PREVIEW_BYTES; video and audio up to the attachment limit (2 GiB). */
export function previewableSize(name: string | undefined, mime: string | undefined, size: number): boolean {
  return size > 0 && (size <= MAX_PREVIEW_BYTES || size <= MAX_FILE_ATTACHMENT_BYTES && streamedMedia(name ?? '', mime ?? ''));
}

/** Private folder for preview media; `clearMediaCache` empties it at start. */
export function mediaCacheFolder(): string { return join(app.getPath('temp'), 'Hermes', 'preview-media'); }

/** Removes cache files that a previous run left behind (a crash or a forced quit). */
export async function clearMediaCache(folder: string): Promise<void> {
  try {
    for (const name of await readdir(folder)) if (name.endsWith('.media')) await rm(join(folder, name), { force: true });
  } catch { /* no folder yet */ }
}

/** Size of a local file for the media preview, or undefined when it is not a regular file. */
export async function localFileSize(path: string): Promise<number | undefined> {
  const info = await stat(path).catch(() => undefined);
  return info?.isFile() && info.size > 0 ? info.size : undefined;
}
