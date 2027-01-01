import type { RangeReply } from '@hermes-app/client';
import { CANNOT_PREVIEW, MARKDOWN_RENDER_LIMIT, previewCsp, previewHeaders, previewMime, previewResponse, textPage } from '../shared/browser-policy';

/** Reads the file, or one `Range` of it. Aborting `signal` ends the body. */
export type RangeFetch = (range: string | undefined, signal: AbortSignal) => Promise<RangeReply>;

/** Types Chromium shows as plain text; they open in its own text view, whatever their size. */
const PLAIN_TEXT = new Set(['text/plain', 'text/markdown', 'text/css', 'text/javascript']);
const RANGE = /^bytes=\d*-\d*$/;

/**
 * A preview whose bytes stay at their source (the server, or a local file) — docs/file-preview.md,
 * "Chromium reads the file". Every `hermes-preview:` request passes its `Range` through and its body
 * streams to Chromium, so video, audio, PDF, images and text of any size load the parts Chromium asks for.
 * Nothing is read into memory or copied to disk. Only Markdown up to MARKDOWN_RENDER_LIMIT is read whole,
 * because the reply renderer needs the full text. Closing the preview (`dispose`) ends every open request.
 */
export class StreamedPreview {
  private readonly requests = new Set<AbortController>();
  private disposed = false;
  private markdown?: Promise<Uint8Array>;
  constructor(readonly name: string, readonly mime: string, readonly size: number, private readonly fetchRange: RangeFetch) {
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error('The file is empty.');
  }

  /** The reply for the preview page (`rawAsset` false) or for a page's resource (`rawAsset` true). */
  async response(rawAsset: boolean, range: string | null): Promise<Response> {
    if (this.disposed) throw new Error('Preview closed');
    const type = previewMime(this.name, this.mime);
    if (!rawAsset && type === 'application/octet-stream') return new Response(textPage(this.name, CANNOT_PREVIEW), { headers: previewHeaders('text/html', previewCsp(type)) });
    if (!rawAsset && type === 'text/markdown' && this.size <= MARKDOWN_RENDER_LIMIT) return previewResponse({ name: this.name, mime: this.mime, bytes: await this.whole() });
    return this.proxy(!rawAsset && PLAIN_TEXT.has(type) ? 'text/plain' : type, previewCsp(type), range && RANGE.test(range) ? range : undefined);
  }

  /** Ends every open request. A later `response` fails. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const request of this.requests) request.abort();
    this.requests.clear();
  }

  private async proxy(contentType: string, csp: string, range: string | undefined): Promise<Response> {
    const controller = new AbortController(), finish = () => { this.requests.delete(controller); };
    this.requests.add(controller);
    let reply: RangeReply;
    try { reply = await this.fetchRange(range, controller.signal); } catch (error) { finish(); throw error; }
    const headers: Record<string, string> = { ...previewHeaders(contentType, csp), 'Accept-Ranges': 'bytes' };
    if (reply.status === 416) {
      finish(); await reply.body?.cancel().catch(() => {});
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': reply.contentRange ?? `bytes */${this.size}` } });
    }
    const whole = reply.status === 200;
    if (!reply.body || (!whole && reply.status !== 206) || (whole && reply.contentLength !== undefined && reply.contentLength !== String(this.size))) {
      finish(); await reply.body?.cancel().catch(() => {}); controller.abort();
      throw new Error('The file is unavailable.');
    }
    if (reply.contentLength !== undefined) headers['Content-Length'] = reply.contentLength;
    if (!whole && reply.contentRange) headers['Content-Range'] = reply.contentRange;
    const reader = reply.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      pull: async output => {
        try {
          const chunk = await reader.read();
          if (chunk.done) { finish(); output.close(); } else output.enqueue(chunk.value);
        } catch (error) { finish(); output.error(error); }
      },
      // Chromium cancels a request when it seeks or the element goes away: stop the source too.
      cancel: () => { finish(); controller.abort(); void reader.cancel().catch(() => {}); },
    });
    return new Response(body, { status: whole ? 200 : 206, headers });
  }

  /** The whole file (Markdown for the reply renderer), read once. */
  private whole(): Promise<Uint8Array> {
    this.markdown ??= (async () => {
      const response = await this.proxy('application/octet-stream', "default-src 'none'", undefined);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength !== this.size) throw new Error('The file is incomplete.');
      return bytes;
    })();
    this.markdown.catch(() => { this.markdown = undefined; });
    return this.markdown;
  }
}

/** A local file (new-chat composer) read in place: `open` answers one range of it from disk. */
export function localRangeFetch(open: (range: string | undefined) => Response): RangeFetch {
  return async (range, signal) => {
    const response = open(range);
    signal.addEventListener('abort', () => { void response.body?.cancel().catch(() => {}); }, { once: true });
    return { status: response.status, contentRange: response.headers.get('content-range') ?? undefined, contentLength: response.headers.get('content-length') ?? undefined, body: response.body };
  };
}
