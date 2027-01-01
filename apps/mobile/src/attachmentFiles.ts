import { File, Paths } from 'expo-file-system';
import type { Attachment, HermesClient } from '../../../packages/client/src/index';
import { appDownloadLimit, MAX_ATTACHMENT_BYTES, MAX_FILE_ATTACHMENT_BYTES, type PickedAttachment } from './attachmentHelpers';
import { previewKind, previewSuffix, type PreviewKind } from './filePreviewKind';
import { fileSize, nativeNumber } from './nativeNumber';

let fileSequence = 0;
/** A private cache file. The suffix keeps the original extension (AVPlayer and WKWebView need it). */
export function ownedFile(suffix = ''): File { return new File(Paths.cache, `hermes-attachment-${Date.now()}-${++fileSequence}${suffix}`); }
export function forgetFile(file: File) { try { if (file.exists) file.delete(); } catch { /* cache cleanup is best effort */ } }

let activeTransfers = 0;
const transferWaiters: Array<() => void> = [];
/** At most three attachment transfers (uploads and downloads) run at once. */
export async function attachmentSlot(signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) throw new Error('aborted');
  const release = () => { const next = transferWaiters.shift(); if (next) next(); else activeTransfers--; };
  if (activeTransfers >= 3) await new Promise<void>((resolve, reject) => {
    const resume = () => { signal.removeEventListener('abort', abort); resolve(); };
    const abort = () => { const index = transferWaiters.indexOf(resume); if (index >= 0) transferWaiters.splice(index, 1); reject(new Error('aborted')); };
    if (signal.aborted) { reject(new Error('aborted')); return; }
    signal.addEventListener('abort', abort, { once: true }); transferWaiters.push(resume);
  });
  else activeTransfers++;
  if (signal.aborted) { release(); throw new Error('aborted'); }
  return release;
}

/**
 * Upload one picked source. A file goes through the native file upload, so up to
 * 100 MiB never enters JS memory; a larger file uploads in chunks read one at a time;
 * pasted bytes go as bytes. Resolves undefined when `stale()` is true just before the
 * upload starts.
 */
export async function uploadSource(client: HermesClient, threadId: string, source: PickedAttachment, signal: AbortSignal,
  stale: () => boolean): Promise<Attachment | undefined> {
  if (source.uri && !source.data && fileSize(new File(source.uri)) > MAX_ATTACHMENT_BYTES) {
    const file = new File(source.uri), size = fileSize(file);
    if (!client.supportsChunkedUpload || size > Math.min(client.uploadMaxBytes, MAX_FILE_ATTACHMENT_BYTES)) throw new Error('invalid size');
    if (stale()) return undefined;
    const handle = file.open();
    try {
      return await client.uploadChunked(threadId, source.name, size, async (offset, length) => {
        handle.offset = offset;
        return handle.readBytesSync(length);
      }, signal);
    } finally { handle.close(); }
  }
  if (source.uri && !source.data && client.supportsFileTransfer) {
    const size = fileSize(new File(source.uri));
    if (!size || size > MAX_ATTACHMENT_BYTES) throw new Error('invalid size');
    if (stale()) return undefined;
    return client.uploadFile(threadId, source.name, { uri: source.uri, size }, signal);
  }
  const bytes = source.data ?? await new File(source.uri!).bytes();
  if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) throw new Error('invalid size');
  if (stale()) return undefined;
  return client.upload(threadId, source.name, bytes, signal);
}

/** The first bytes of a file, for signature checks, without reading the whole file. */
function leadingBytes(file: File, length: number): Uint8Array {
  const handle = file.open();
  try { return handle.readBytesSync(Math.min(length, fileSize(file))); } finally { handle.close(); }
}

export type LoadedAttachment = { uri: string; kind: PreviewKind };

/**
 * Downloaded message attachments of one Thread page. Message rows and the
 * gallery share it, so a file downloads once. Authenticated SDK bytes only; no
 * token-bearing URLs. A viewer never uses these files directly: it copies them,
 * because `dispose()` can run while a viewer route is still visible.
 */
export type DownloadProgress = { received: number; total?: number };

export class AttachmentFiles {
  private ready = new Map<string, LoadedAttachment>();
  private progress = new Map<string, DownloadProgress>();
  private progressListeners = new Set<() => void>();
  private progressNotified = 0;
  private pending = new Map<string, { controller: AbortController; task: Promise<LoadedAttachment | undefined> }>();
  private files: File[] = [];
  private generation = 0;
  private tiles = new Map<string, string>();
  private tilePending = new Map<string, { controller: AbortController; task: Promise<string | undefined> }>();
  constructor(readonly client: HermesClient, readonly threadId: string) {}

  peek(id: string): LoadedAttachment | undefined { return this.ready.get(id); }
  /** Bytes received so far for a running download, or undefined. */
  downloadProgress(id: string): DownloadProgress | undefined { return this.progress.get(id); }
  /** Called at most about 4 times a second while downloads run. */
  onProgress(listener: () => void): () => void { this.progressListeners.add(listener); return () => { this.progressListeners.delete(listener); }; }
  private report(id: string, value: DownloadProgress | undefined, force = false) {
    if (value) this.progress.set(id, value); else this.progress.delete(id);
    const now = Date.now();
    if (!force && now - this.progressNotified < 250) return;
    this.progressNotified = now;
    this.progressListeners.forEach(listener => listener());
  }

  /** Rejects when the download fails. Resolves undefined only when `dispose()` ended it. */
  load(attachment: Attachment): Promise<LoadedAttachment | undefined> {
    if (attachment.state !== 'available') return Promise.reject(new Error('unavailable'));
    const done = this.ready.get(attachment.id);
    if (done) return Promise.resolve(done);
    const running = this.pending.get(attachment.id);
    if (running) return running.task;
    const controller = new AbortController(), generation = this.generation, name = attachment.name || '';
    const task = (async (): Promise<LoadedAttachment | undefined> => {
      let release: (() => void) | undefined;
      try {
        release = await attachmentSlot(controller.signal);
        if (attachment.size && attachment.size > appDownloadLimit(this.client.supportsFileTransfer)) throw new Error('too large');
        let file: File, head: Uint8Array;
        if (this.client.supportsFileTransfer) {
          // Native download straight into the cache file: the bytes never enter JS memory.
          file = ownedFile(previewSuffix(name));
          try {
            this.report(attachment.id, { received: 0, total: attachment.size }, true);
            const size = await this.client.downloadFile(this.threadId, attachment.id, file.uri, controller.signal,
              received => { if (generation === this.generation) this.report(attachment.id, { received, total: attachment.size }); });
            if (!size || size > MAX_FILE_ATTACHMENT_BYTES || size !== fileSize(file) || (attachment.size !== undefined && attachment.size !== size)) throw new Error('invalid body');
            head = leadingBytes(file, 16);
          } catch (error) { forgetFile(file); throw error; }
          if (controller.signal.aborted || generation !== this.generation) { forgetFile(file); return undefined; }
        } else {
          const bytes = await this.client.download(this.threadId, attachment.id, controller.signal);
          if (bytes.length > MAX_ATTACHMENT_BYTES || !bytes.length || (attachment.size !== undefined && attachment.size !== bytes.length)) throw new Error('invalid body');
          if (controller.signal.aborted || generation !== this.generation) return undefined;
          file = ownedFile(previewSuffix(name)); file.create();
          try { file.writeSync(bytes); } catch (error) { forgetFile(file); throw error; }
          head = bytes.subarray(0, 16);
        }
        this.files.push(file);
        const entry: LoadedAttachment = { uri: file.uri, kind: previewKind(name, attachment.mime, head) };
        this.ready.set(attachment.id, entry);
        return entry;
      } catch (error) {
        if (controller.signal.aborted || generation !== this.generation) return undefined;
        throw error;
      } finally {
        release?.();
        if (this.pending.get(attachment.id)?.controller === controller) this.pending.delete(attachment.id);
        if (generation === this.generation && this.progress.has(attachment.id)) this.report(attachment.id, undefined, true);
      }
    })();
    this.pending.set(attachment.id, { controller, task });
    return task;
  }

  /** URI of the server's small image, once loaded. */
  peekThumbnail(id: string): string | undefined { return this.tiles.get(id); }

  /**
   * The server's small image of an image attachment (capability `attachment_thumbnails`, 256 px long edge) in a
   * cache file, whatever the original size. The original still downloads only when the gallery opens it.
   * Rejects when the server cannot make one; resolves undefined only when `dispose()` ended it.
   */
  thumbnail(attachment: Attachment): Promise<string | undefined> {
    if (!this.client.supportsAttachmentThumbnails || attachment.state !== 'available') return Promise.reject(new Error('unavailable'));
    const done = this.tiles.get(attachment.id);
    if (done) return Promise.resolve(done);
    const running = this.tilePending.get(attachment.id);
    if (running) return running.task;
    const controller = new AbortController(), generation = this.generation;
    const task = (async (): Promise<string | undefined> => {
      let release: (() => void) | undefined;
      const file = ownedFile('.webp');
      try {
        release = await attachmentSlot(controller.signal);
        if (this.client.supportsFileTransfer) {
          const size = await this.client.thumbnailFile(this.threadId, attachment.id, file.uri, controller.signal, 256);
          if (!size || size !== fileSize(file)) throw new Error('invalid body');
        } else {
          const bytes = await this.client.thumbnail(this.threadId, attachment.id, controller.signal, 256);
          if (!bytes.length) throw new Error('invalid body');
          file.create(); file.writeSync(bytes);
        }
        if (controller.signal.aborted || generation !== this.generation) { forgetFile(file); return undefined; }
        this.files.push(file); this.tiles.set(attachment.id, file.uri);
        return file.uri;
      } catch (error) {
        forgetFile(file);
        if (controller.signal.aborted || generation !== this.generation) return undefined;
        throw error;
      } finally {
        release?.();
        if (this.tilePending.get(attachment.id)?.controller === controller) this.tilePending.delete(attachment.id);
      }
    })();
    this.tilePending.set(attachment.id, { controller, task });
    return task;
  }

  /** Ends running downloads and deletes the files. The instance stays usable (effect replay). */
  dispose() {
    this.generation++;
    this.pending.forEach(entry => entry.controller.abort()); this.pending.clear();
    this.tilePending.forEach(entry => entry.controller.abort()); this.tilePending.clear(); this.tiles.clear();
    this.ready.clear(); this.progress.clear();
    this.files.forEach(forgetFile); this.files = [];
  }
}

/** "45% · 67 of 150 MB" or "67 MB" when the size is unknown. */
export function progressLabel({ received, total }: DownloadProgress): string {
  received = nativeNumber(received); total = nativeNumber(total);
  const mb = (bytes: number) => bytes < 10 * 1024 * 1024 ? (bytes / 1048576).toFixed(1) : String(Math.round(bytes / 1048576));
  if (!total) return `${mb(received)} MB`;
  return `${Math.min(100, Math.floor(received / total * 100))}% · ${mb(received)} of ${mb(total)} MB`;
}
