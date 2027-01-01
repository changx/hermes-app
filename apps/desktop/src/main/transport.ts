import type { ConditionalHeaders, HttpTransport, SocketFactory } from "@hermes-app/client";
import { Agent, setGlobalDispatcher } from "undici";
import WebSocket from "ws";
import { trackSocket } from "./socket-registry";
import { open, rm } from "node:fs/promises";
import { MAX_ATTACHMENT_BYTES, MAX_WORKSPACE_FILE_BYTES } from "../shared/attachment-input";

/** Node's fetch (undici) closes an idle HTTPS connection after 4 s, so the first
 * request after the user types (create, send) paid a new TLS handshake: 0.5-1.2 s
 * from Beijing. Keep idle connections for 60 s; Cloudflare keeps them at least
 * that long (measured 55 s reuse on both servers). Call once at startup. */
export const installHttpKeepAlive = (): void => {
  setGlobalDispatcher(new Agent({ keepAliveTimeout: 60_000, keepAliveMaxTimeout: 600_000 }));
};

// AGENTS.md keeps its 10 MiB text guard, separate from the 100 MiB attachment limit.
const AGENTS_TEXT_BYTES = 10 * 1024 * 1024;
const MAX_REPLY_BYTES = 64 * 1024;
const MAX_AGENTS_REPLY_BYTES = 6 * AGENTS_TEXT_BYTES + 4096;
const MAX_WORKSPACE_REPLY_BYTES = 1024 * 1024;
// Directory pages: up to 500 rows (plugin `catalogue_page_limit`); a large directory's
// page is about 225 KB, far above the ordinary 64 KiB reply limit. 4 MiB is 8 KiB per row.
const MAX_CATALOGUE_REPLY_BYTES = 4 * 1024 * 1024;
/** A preview range request fails when the server sends no headers in this time. */
const RANGE_HEADERS_MS = 30_000;
const ETAG = /^"[0-9a-f]{64}"$/;

export const normalizeBaseUrl = (value: string, allowLoopback = false): string => {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Enter a valid HTTPS server address.");
  }
  const loopback = allowLoopback && url.protocol === "http:" && ["127.0.0.1", "::1", "localhost"].includes(url.hostname);
  if ((!loopback && url.protocol !== "https:") || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Enter an HTTPS server address without a path, account details, or query parameters.");
  }
  return `${url.protocol}//${url.host}`;
};

const retryAfterMs = (value: string | null): number | undefined => {
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
};

const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
const responseBody = async (response: Response, maxBytes = MAX_REPLY_BYTES): Promise<unknown> => {
  // Bound decompressed UTF-8 bytes while reading, not UTF-16 characters after allocation.
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error("Server response is too large.");
      }
      chunks.push(decoder.decode(chunk.value, { stream: true }));
    }
    chunks.push(decoder.decode());
  } finally { reader.releaseLock(); }
  const raw = chunks.join("");
  if (!raw) return null;
  return response.headers.get("content-type")?.includes("json") ? JSON.parse(raw) : raw;
};

export const mainTransport = (baseUrl: string, allowLoopback = false): { http: HttpTransport; socket: SocketFactory } => {
  const base = normalizeBaseUrl(baseUrl, allowLoopback);
  const authorization = (token: string) => ({ Authorization: `Bearer ${token}` });
  // Only the two exact HTTP preconditions used by the workspace API are forwarded.
  const precondition = (headers: ConditionalHeaders): Record<string, string> => {
    const match = headers['If-Match'], create = headers['If-None-Match'];
    if (typeof match === 'string' && create === undefined && ETAG.test(match)) return { 'If-Match': match };
    if (create === '*' && match === undefined) return { 'If-None-Match': '*' };
    throw new Error('Invalid file version.');
  };
  const json = async (method: string, path: string, token: string, body?: unknown, signal?: AbortSignal, conditions?: ConditionalHeaders) => {
    const response = await fetch(base + path, {
      method,
      headers: { ...authorization(token), ...(conditions ? precondition(conditions) : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal,
    });
    const retry = retryAfterMs(response.headers.get("retry-after"));
    const historyRead = method === "GET" && /^\/v1\/threads\/[A-Za-z0-9_-]+\/messages(?:\?|$)/.test(path);
    // AGENTS.md keeps the 10 MiB text guard; escaped JSON can need six bytes per text byte.
    const agentsRead = method === "GET" && /^\/v1\/channels\/[A-Za-z0-9_-]+\/agents$/.test(path);
    const workspaceRead = method === "GET" && /^\/v1\/channels\/[A-Za-z0-9_-]+\/(?:files|attachments)(?:\?|$)/.test(path);
    const catalogueRead = method === "GET" && /^\/v1\/catalogue(?:\/threads)?(?:\?|$)/.test(path);
    const maxBytes = !response.ok ? MAX_REPLY_BYTES : historyRead ? MAX_HISTORY_BYTES : agentsRead ? MAX_AGENTS_REPLY_BYTES : workspaceRead ? MAX_WORKSPACE_REPLY_BYTES : catalogueRead ? MAX_CATALOGUE_REPLY_BYTES : MAX_REPLY_BYTES;
    return { status: response.status, body: await responseBody(response, maxBytes), ...(retry === undefined ? {} : { retryAfterMs: retry }) };
  };
  const http: HttpTransport = {
    request: (method, path, token, body, signal) => json(method, path, token, body, signal),
    conditionalRequest: (method, path, token, headers, body, signal) => json(method, path, token, body, signal, headers),
    async putBytes(path, token, headers, bytes, signal) {
      if (!/^\/v1\/channels\/[A-Za-z0-9_-]+\/file\?path=[^&#]+$/.test(path)) throw new Error("Invalid workspace file path.");
      if (!bytes.byteLength || bytes.byteLength > MAX_WORKSPACE_FILE_BYTES) throw new Error("File size is unsupported.");
      const response = await fetch(base + path, {
        method: "PUT",
        headers: { ...authorization(token), ...precondition(headers), "Content-Type": "application/octet-stream" },
        body: bytes as unknown as BodyInit,
        redirect: "error",
        signal,
      });
      const retry = retryAfterMs(response.headers.get("retry-after"));
      return { status: response.status, body: await responseBody(response), ...(retry === undefined ? {} : { retryAfterMs: retry }) };
    },
    // One chunk of a chunked upload (files above the 100 MB edge limit).
    async uploadChunk(path, token, bytes, signal) {
      if (!/^\/v1\/threads\/[A-Za-z0-9_-]+\/uploads\/up_[0-9a-f]{32}\?offset=\d+$/.test(path)) throw new Error("Invalid upload path.");
      if (!bytes.byteLength || bytes.byteLength > 64 * 1024 * 1024) throw new Error("Chunk size is unsupported.");
      const response = await fetch(base + path, {
        method: "PUT",
        headers: { ...authorization(token), "Content-Type": "application/octet-stream" },
        body: bytes as unknown as BodyInit,
        redirect: "error",
        signal,
      });
      const retry = retryAfterMs(response.headers.get("retry-after"));
      return { status: response.status, body: await responseBody(response), ...(retry === undefined ? {} : { retryAfterMs: retry }) };
    },
    async upload(path, token, name, bytes, signal) {
      if (!name || name.length > 180 || name === "." || name === ".." || /[/\\\x00\r\n]/.test(name)) throw new Error("Invalid attachment name.");
      if (!bytes.byteLength || bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new Error("Attachment size is unsupported.");
      const response = await fetch(base + path, {
        method: "POST",
        headers: { ...authorization(token), "X-File-Name": encodeURIComponent(name), "X-File-Name-Encoding": "percent-utf8", "Content-Type": "application/octet-stream" },
        body: bytes as unknown as BodyInit,
        redirect: "error",
        signal,
      });
      const retry = retryAfterMs(response.headers.get("retry-after"));
      return { status: response.status, body: await responseBody(response), ...(retry === undefined ? {} : { retryAfterMs: retry }) };
    },
    async download(path, token, signal) {
      // Ask for the original bytes. A proxy (Cloudflare) can still compress text files and then
      // drops Content-Length; fetch decodes the body, so bound the decoded bytes while reading.
      // Callers compare the result with the attachment's authoritative size.
      const response = await fetch(base + path, { headers: { ...authorization(token), "Accept-Encoding": "identity" }, redirect: "error", signal });
      if (!response.ok) return { status: response.status, body: new Uint8Array() };
      const encoding = (response.headers.get("content-encoding") ?? "identity").trim().toLowerCase();
      const length = encoding === "identity" ? response.headers.get("content-length") : null;
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_ATTACHMENT_BYTES)) throw new Error("Attachment size is unsupported.");
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (reader) {
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > MAX_ATTACHMENT_BYTES) { await reader.cancel(); throw new Error("Attachment size is unsupported."); }
            chunks.push(chunk.value);
          }
        } finally { reader.releaseLock(); }
      }
      const body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
      if (length !== null && size !== Number(length)) throw new Error("Attachment download is incomplete.");
      return { status: response.status, body };
    },
    // Preview: one HTTP Range passes through unchanged and the body streams to Chromium (docs/file-preview.md).
    // Only the wait for the headers has a deadline; a playing video keeps its stream open.
    async downloadRange(path, token, range, signal) {
      if (range !== undefined && !/^bytes=\d*-\d*$/.test(range)) throw new Error("Invalid range.");
      const controller = new AbortController(), abort = () => controller.abort();
      if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, RANGE_HEADERS_MS);
      try {
        const response = await fetch(base + path, { headers: { ...authorization(token), "Accept-Encoding": "identity", ...(range ? { Range: range } : {}) }, redirect: "error", signal: controller.signal });
        const encoding = (response.headers.get("content-encoding") ?? "identity").trim().toLowerCase();
        if (encoding !== "identity") { await response.body?.cancel().catch(() => {}); throw new Error("Attachment was transformed."); }
        if (![200, 206, 416].includes(response.status)) { await response.body?.cancel().catch(() => {}); return { status: response.status, body: null }; }
        const contentRange = response.headers.get("content-range") ?? undefined, contentLength = response.headers.get("content-length") ?? undefined;
        return { status: response.status, contentRange, contentLength, body: response.body };
      } finally { clearTimeout(timer); }
    },
    // Save/Open: stream to disk, so any size works without holding the file in memory.
    // Agent files have no size cap. Removes the partial file on any failure.
    async downloadFile(path, token, destination, signal, onProgress) {
      const response = await fetch(base + path, { headers: { ...authorization(token), "Accept-Encoding": "identity" }, redirect: "error", signal });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); return { status: response.status, size: 0 }; }
      const encoding = (response.headers.get("content-encoding") ?? "identity").trim().toLowerCase();
      const length = encoding === "identity" ? response.headers.get("content-length") : null;
      if (length !== null && !/^\d+$/.test(length)) { await response.body?.cancel().catch(() => {}); throw new Error("Attachment size is unsupported."); }
      const output = await open(destination, "wx", 0o600);
      let size = 0;
      try {
        const reader = response.body?.getReader();
        if (reader) {
          try {
            while (true) {
              const chunk = await reader.read();
              if (chunk.done) break;
              size += chunk.value.byteLength;
              await output.write(chunk.value);
              onProgress?.(size, length === null ? undefined : Number(length));
            }
          } finally { reader.releaseLock(); }
        }
        await output.sync();
        if (length !== null && size !== Number(length)) throw new Error("Attachment download is incomplete.");
      } catch (error) {
        await output.close().catch(() => {});
        await rm(destination, { force: true });
        throw error;
      }
      await output.close();
      return { status: response.status, size };
    },
  };

  const socket: SocketFactory = {
    connect(path, token, signal) {
      if (signal.aborted) return Promise.reject(new Error("aborted"));
      return new Promise((resolve, reject) => {
        const url = base.replace(/^http/, "ws") + path;
        const ws = trackSocket(new WebSocket(url, { headers: authorization(token), followRedirects: false, maxPayload: MAX_REPLY_BYTES }));
        let settled = false;
        let closed = false;
        let messageListener: ((data: string) => void) | null = null;
        let closeListener: (() => void) | null = null;
        const pending: string[] = [];
        const abort = () => {
          ws.close();
          if (!settled) { settled = true; reject(new Error("aborted")); }
        };
        signal.addEventListener("abort", abort, { once: true });
        ws.once("open", () => {
          if (settled || signal.aborted) return abort();
          settled = true;
          signal.removeEventListener("abort", abort);
          resolve({
            onMessage(listener) { messageListener = listener; for (const item of pending.splice(0)) listener(item); },
            onClose(listener) { closeListener = listener; if (closed) listener(); },
            send(data) { if (ws.readyState === WebSocket.OPEN) ws.send(data); },
            close() { messageListener = null; closeListener = null; pending.length = 0; ws.close(); },
          });
        });
        ws.on("message", (data, binary) => {
          if (binary) return ws.close(1003);
          const text = data.toString();
          if (messageListener) messageListener(text);
          else if (pending.length < 32) pending.push(text);
          else ws.close(1009);
        });
        ws.once("close", () => { closed = true; if (!settled) { settled = true; reject(new Error("WebSocket connection failed")); } closeListener?.(); });
        ws.once("error", () => { if (!settled) { settled = true; reject(new Error("WebSocket connection failed")); } else ws.close(); });
      });
    },
  };
  return { http, socket };
};
