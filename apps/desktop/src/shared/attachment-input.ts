// Message attachment upload limit: the Cloudflare edge in front of the App
// connections accepts request bodies up to 100 MiB.
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
// In-memory preview (browser sidebar, gallery, image thumbnails) stays at 10 MiB.
// Larger video and audio stream from a cache file (main/media-file.ts), up to MAX_FILE_ATTACHMENT_BYTES.
export const MAX_PREVIEW_BYTES = 10 * 1024 * 1024;
// Channel workspace files: the server keeps its own 10 MiB file limit.
export const MAX_WORKSPACE_FILE_BYTES = 10 * 1024 * 1024;
// Files on disk above 100 MiB upload in chunks (server `chunked_uploads`), up to 2 GiB.
// Pasted bytes without a file stay at MAX_ATTACHMENT_BYTES: they are held in memory.
export const MAX_FILE_ATTACHMENT_BYTES = 2 * 1024 * 1024 * 1024;
export const ATTACHMENT_SIZE_RULE = 'Choose up to eight files, each between 1 byte and 2 GB.';
export const PASTED_SIZE_RULE = 'Pasted files can be up to 100 MB. Save larger ones to disk and attach them.';
export const MAX_ATTACHMENT_FILES = 8;
export type AttachmentInput = string | { name: string; bytes: Uint8Array };

// Validate the entire request before reading disk or starting any uploads.
export function attachmentInputs(value: unknown): AttachmentInput[] {
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENT_FILES) throw new Error('Choose no more than eight files.');
  return value.map(item => {
    if (typeof item === 'string') {
      if (!item || item.length > 4096 || item.includes('\0')) throw new Error('Invalid attachment path.');
      return item;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || typeof item.name !== 'string' || !item.name || item.name.length > 180
      || item.name === '.' || item.name === '..' || /[/\\\x00-\x1f\x7f]/.test(item.name)
      || !(item.bytes instanceof Uint8Array) || !item.bytes.byteLength || item.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error('Invalid attachment.');
    }
    return { name: item.name, bytes: item.bytes };
  });
}

/** Image types the server makes a thumbnail of (plugin `thumbnails.py`, capability `attachment_thumbnails`). */
export function serverThumbnailImage(name: string, mime = ''): boolean {
  const type = mime.toLowerCase().split(';')[0].trim();
  return /^image\/(png|jpeg|gif|webp|bmp|tiff|heic|heif|avif|x-icon)$/.test(type) || /\.(png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i.test(name);
}
/** GIF and WebP up to MAX_PREVIEW_BYTES show their original, so an animation still plays in the message. */
export function showsOriginalImage(name: string, mime: string, size: number): boolean {
  return size > 0 && size <= MAX_PREVIEW_BYTES && (/^image\/(gif|webp)$/i.test(mime.split(';')[0].trim()) || /\.(gif|webp)$/i.test(name));
}
