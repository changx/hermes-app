import { open } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { attachmentInputs, MAX_PREVIEW_BYTES } from '../shared/attachment-input';
import type { PreviewDocument } from '../shared/browser-policy';
import { MediaFile, previewableSize, streamedMedia } from './media-file';

/** A local file of the new-chat composer. Video and audio above MAX_PREVIEW_BYTES play from the file in place. */
export async function localPreview(value: unknown): Promise<PreviewDocument | MediaFile> {
  const input = attachmentInputs([value])[0];
  if (typeof input !== 'string') return { ...input, mime: 'application/octet-stream' };
  if (!isAbsolute(input)) throw new Error('Invalid file path');
  const handle = await open(input, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || !info.size || !previewableSize(basename(input), undefined, info.size)) throw new Error('Unsupported file size');
    if (info.size > MAX_PREVIEW_BYTES && streamedMedia(basename(input), '')) return MediaFile.local(basename(input), 'application/octet-stream', info.size, input);
    const bytes = new Uint8Array(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('The file changed while it was being read.');
      offset += bytesRead;
    }
    if ((await handle.stat()).size !== info.size) throw new Error('The file changed while it was being read.');
    attachmentInputs([{ name: basename(input), bytes }]);
    return { name: basename(input), mime: 'application/octet-stream', bytes };
  } finally { await handle.close(); }
}
