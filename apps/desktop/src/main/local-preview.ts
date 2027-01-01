import { stat } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { attachmentInputs } from '../shared/attachment-input';
import type { PreviewDocument } from '../shared/browser-policy';
import { MediaFile } from './media-file';
import { localRangeFetch, StreamedPreview } from './streamed-preview';

/** A file of the new-chat composer. A file on disk is read in place with Range, any size and type; pasted bytes are in memory. */
export async function localPreview(value: unknown): Promise<PreviewDocument | StreamedPreview> {
  const input = attachmentInputs([value])[0];
  if (typeof input !== 'string') return { ...input, mime: 'application/octet-stream' };
  if (!isAbsolute(input)) throw new Error('Invalid file path');
  const info = await stat(input);
  if (!info.isFile() || !info.size) throw new Error('Unsupported file size');
  const name = basename(input), file = MediaFile.local(name, 'application/octet-stream', info.size, input);
  return new StreamedPreview(name, 'application/octet-stream', info.size, localRangeFetch(range => file.response(range)));
}
