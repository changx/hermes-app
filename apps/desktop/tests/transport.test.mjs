import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { WebSocketServer } from "ws";

const desktopRoot = new URL("..", import.meta.url).pathname;
const bundle = await build({
  entryPoints: [new URL("../src/main/transport.ts", import.meta.url).pathname],
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
});
const module = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const { mainTransport, normalizeBaseUrl, installHttpKeepAlive } = module.exports;

test("HTTP history accepts a complete snapshot larger than the ordinary reply limit", async (t) => {
  const payload = { complete: true, messages: [{ text: "历史".repeat(40_000) }], next_cursor: null, older_cursor: null };
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(payload));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { http } = mainTransport(`http://127.0.0.1:${server.address().port}`, true);
  const reply = await http.request("GET", "/v1/threads/th_test/messages?full=true", "test-token");
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body, payload);
});

test("reply limits count UTF-8 bytes and only successful history GETs get the larger budget", async (t) => {
  const server = createServer((request, response) => {
    const status = request.url.includes("error") ? 503 : 200;
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify({ text: "汉".repeat(30_000) }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { http } = mainTransport(`http://127.0.0.1:${server.address().port}`, true);
  for (const [method, path] of [
    ["GET", "/v1/snapshot"], ["POST", "/v1/threads/th_test/messages"],
    ["GET", "/v1/threads/th_test/messages/other"], ["GET", "/v1/threads/th_test/messages?error=true"],
  ]) await assert.rejects(http.request(method, path, "test-token"), /response is too large/);
  const reply = await http.request("GET", "/v1/threads/th_test/messages?latest=true", "test-token");
  assert.equal(reply.body.text, "汉".repeat(30_000));
});

test("catalogue pages of 500 rows fit; other ordinary replies keep 64 KiB", async (t) => {
  // A 500-row page of a large directory is about 225 KB (jamie: 801 rows); 1000 bytes per row here.
  const row = i => ({ kind: "session", value: { id: "th_" + String(i).padStart(32, "0"), project_id: "p_1", title: "标".repeat(300), archived: false, running: false } });
  const page = { items: Array.from({ length: 500 }, (_, i) => row(i)), next_after: null };
  const server = createServer((request, response) => {
    const status = request.url.includes("error") ? 503 : 200;
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(request.url.startsWith("/v1/catalogue") ? page : { text: "汉".repeat(30_000) }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { http } = mainTransport(`http://127.0.0.1:${server.address().port}`, true);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) > 450_000);
  for (const path of ["/v1/catalogue?limit=500", "/v1/catalogue?limit=500&after=session%3Ath_1", "/v1/catalogue/threads?id=th_1&id=th_2"]) {
    const reply = await http.request("GET", path, "test-token");
    assert.equal(reply.body.items.length, 500, path);
  }
  for (const [method, path] of [["GET", "/v1/catalogue?limit=500&error=true"], ["POST", "/v1/catalogue"], ["GET", "/v1/catalogue-other"], ["GET", "/v1/snapshot"]])
    await assert.rejects(http.request(method, path, "test-token"), /response is too large/, method + " " + path);
});

test("history streaming rejects beyond 64 MiB and cancels without consuming the entire response", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let pulled = 0, cancelled = false;
  const chunk = new Uint8Array(1024 * 1024).fill(32);
  globalThis.fetch = async () => new Response(new ReadableStream({
    pull(controller) { pulled++; controller.enqueue(chunk); },
    cancel() { cancelled = true; },
  }), { headers: { "content-type": "application/json" } });
  const { http } = mainTransport("https://example.com");
  await assert.rejects(http.request("GET", "/v1/threads/th_test/messages?full=true", "test-token"), /response is too large/);
  assert.equal(cancelled, true);
  assert.ok(pulled <= 66, `read ${pulled} chunks`);
});

test("streaming preserves split Unicode, exact ordinary byte boundary and cancellation", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const { http } = mainTransport("https://example.com");
  const raw = new TextEncoder().encode(JSON.stringify({ text: "😀历史" }));
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) { for (const byte of raw) controller.enqueue(new Uint8Array([byte])); controller.close(); },
  }), { headers: { "content-type": "application/json" } });
  assert.deepEqual((await http.request("GET", "/v1/snapshot", "test-token")).body, { text: "😀历史" });
  globalThis.fetch = async () => new Response("a".repeat(64 * 1024));
  assert.equal((await http.request("GET", "/v1/snapshot", "test-token")).body.length, 64 * 1024);
  globalThis.fetch = async () => new Response("a".repeat(64 * 1024 + 1));
  await assert.rejects(http.request("GET", "/v1/snapshot", "test-token"), /response is too large/);
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) { controller.error(new DOMException("aborted", "AbortError")); },
  }));
  await assert.rejects(http.request("GET", "/v1/threads/th_test/messages?full=true", "test-token"), /aborted/);
});

test("production base URL accepts only a credential-free HTTPS origin", () => {
  assert.equal(normalizeBaseUrl("https://Example.COM/"), "https://example.com");
  for (const value of ["http://example.com", "https://user@example.com", "https://example.com/path", "https://example.com/?token=secret", "file:///tmp/x"]) {
    assert.throws(() => normalizeBaseUrl(value));
  }
  assert.equal(normalizeBaseUrl("http://127.0.0.1:9000", true), "http://127.0.0.1:9000");
  assert.throws(() => normalizeBaseUrl("http://192.168.1.2:9000", true));
});

test("main transport authenticates HTTP and WebSocket with headers, never URL credentials", async (t) => {
  const observed = [];
  const server = createServer((request, response) => {
    observed.push({ kind: "http", url: request.url, authorization: request.headers.authorization });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
  });
  const webSockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    observed.push({ kind: "websocket", url: request.url, authorization: request.headers.authorization });
    webSockets.handleUpgrade(request, socket, head, (ws) => {
      webSockets.emit("connection", ws, request);
      ws.send("ready");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { webSockets.close(); server.close(); });
  const address = server.address();
  assert.equal(typeof address, "object");
  const transport = mainTransport(`http://127.0.0.1:${address.port}`, true);
  const token = "test-secret-never-in-url";
  const reply = await transport.http.request("GET", "/v1/catalogue", token);
  assert.deepEqual(reply.body, { ok: true });

  const controller = new AbortController();
  const socket = await transport.socket.connect("/v1/live", token, controller.signal);
  const message = await new Promise((resolve) => socket.onMessage(resolve));
  assert.equal(message, "ready");
  socket.close();
  assert.deepEqual(observed, [
    { kind: "http", url: "/v1/catalogue", authorization: `Bearer ${token}` },
    { kind: "websocket", url: "/v1/live", authorization: `Bearer ${token}` },
  ]);
  assert.equal(observed.some((item) => item.url.includes(token)), false);
});

// Cloudflare compresses text attachments (Content-Encoding: br/gzip) and drops Content-Length.
test("attachment download accepts a proxy-compressed reply without Content-Length and asks for identity", async (t) => {
  const { gzipSync, brotliCompressSync } = await import("node:zlib");
  const text = Buffer.from("# Report\n\n" + "Markdown body line.\n".repeat(600));
  const seen = [];
  const server = createServer((request, response) => {
    seen.push(request.headers["accept-encoding"]);
    if (request.url.endsWith("/br")) { response.writeHead(200, { "content-type": "text/markdown", "content-encoding": "br" }); response.end(brotliCompressSync(text)); return; }
    if (request.url.endsWith("/gzip")) { const body = gzipSync(text); response.writeHead(200, { "content-type": "text/markdown", "content-encoding": "gzip", "content-length": String(body.length) }); response.end(body); return; }
    if (request.url.endsWith("/plain")) { response.writeHead(200, { "content-type": "text/markdown", "content-length": String(text.length) }); response.end(text); return; }
    if (request.url.endsWith("/huge")) { response.writeHead(200, { "content-type": "application/octet-stream", "content-encoding": "gzip" }); response.end(gzipSync(Buffer.alloc(100 * 1024 * 1024 + 1))); return; }
    response.writeHead(404); response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { http } = mainTransport(`http://127.0.0.1:${server.address().port}`, true);
  for (const kind of ["br", "gzip", "plain"]) {
    const reply = await http.download(`/v1/threads/t/attachments/${kind}`, "token");
    assert.equal(reply.status, 200);
    assert.equal(Buffer.from(reply.body).equals(text), true, kind);
  }
  assert.ok(seen.every((value) => value === "identity"), JSON.stringify(seen));
  await assert.rejects(http.download("/v1/threads/t/attachments/huge", "token"), /size is unsupported/);
  assert.equal((await http.download("/v1/threads/t/attachments/missing", "token")).status, 404);
});

test("preview range requests pass one Range through, stream the body and end when aborted", async (t) => {
  const file = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
  const seen = [];
  let closed = 0;
  const server = createServer((request, response) => {
    seen.push({ range: request.headers.range, auth: request.headers.authorization, encoding: request.headers["accept-encoding"] });
    if (request.url.endsWith("/gzip")) { response.writeHead(200, { "content-encoding": "gzip" }); response.end(); return; }
    if (request.url.endsWith("/missing")) { response.writeHead(404); response.end(); return; }
    if (request.url.endsWith("/slow")) { response.writeHead(206, { "content-range": "bytes 0-4095/4096", "content-length": "4096" }); response.write(file.subarray(0, 10)); response.on("close", () => { closed++; }); return; }
    const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
    if (match && Number(match[1]) >= file.length) { response.writeHead(416, { "content-range": `bytes */${file.length}` }); response.end(); return; }
    if (!match) { response.writeHead(200, { "content-length": String(file.length) }); response.end(file); return; }
    const start = Number(match[1]), end = match[2] ? Number(match[2]) : file.length - 1;
    response.writeHead(206, { "content-range": `bytes ${start}-${end}/${file.length}`, "content-length": String(end - start + 1) });
    response.end(file.subarray(start, end + 1));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { http } = mainTransport(`http://127.0.0.1:${server.address().port}`, true);
  const part = await http.downloadRange("/v1/threads/t/attachments/a", "token", "bytes=100-199");
  assert.equal(part.status, 206); assert.equal(part.contentRange, "bytes 100-199/4096"); assert.equal(part.contentLength, "100");
  assert.deepEqual(Buffer.from(await new Response(part.body).arrayBuffer()), file.subarray(100, 200));
  const whole = await http.downloadRange("/v1/threads/t/attachments/a", "token", undefined);
  assert.equal(whole.status, 200); assert.equal(whole.contentLength, "4096");
  assert.deepEqual(Buffer.from(await new Response(whole.body).arrayBuffer()), file);
  const beyond = await http.downloadRange("/v1/threads/t/attachments/a", "token", "bytes=5000-");
  assert.equal(beyond.status, 416); assert.equal(beyond.contentRange, "bytes */4096");
  assert.deepEqual(seen.slice(0, 3).map(item => item.range), ["bytes=100-199", undefined, "bytes=5000-"]);
  assert.ok(seen.every(item => /^\S+ token$/.test(item.auth ?? "") && /^identity(, identity)*$/.test(item.encoding)), "token in the Authorization header, original bytes");
  assert.equal((await http.downloadRange("/v1/threads/t/attachments/missing", "token", "bytes=0-")).status, 404);
  await assert.rejects(http.downloadRange("/v1/threads/t/attachments/gzip", "token", "bytes=0-"), /transformed/);
  await assert.rejects(http.downloadRange("/v1/threads/t/attachments/a", "token", "bytes=1-2,3-4"), /Invalid range/);
  // The stream outlives the call; aborting its signal ends the server response.
  const controller = new AbortController();
  const slow = await http.downloadRange("/v1/threads/t/attachments/slow", "token", "bytes=0-", controller.signal);
  const reader = slow.body.getReader();
  assert.equal((await reader.read()).value.byteLength, 10);
  controller.abort();
  await assert.rejects(reader.read());
  for (let i = 0; i < 100 && !closed; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(closed, 1);
});

test("attachment Save/Open streams files above 100 MiB to disk and removes incomplete files", async (t) => {
  const { mkdtemp, readFile, rm, stat } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const size = 150 * 1024 * 1024, block = Buffer.alloc(1024 * 1024, 7), seen = [];
  const expected = createHash("sha256");
  for (let i = 0; i < size / block.length; i++) expected.update(block);
  const server = createServer((request, response) => {
    seen.push(request.headers["accept-encoding"]);
    if (request.url.endsWith("/big")) {
      response.writeHead(200, { "content-type": "application/zip", "content-length": String(size) });
      let sent = 0;
      const pump = () => { while (sent < size) { sent += block.length; if (!response.write(block)) { response.once("drain", pump); return; } } response.end(); };
      pump(); return;
    }
    if (request.url.endsWith("/cut")) { response.writeHead(200, { "content-length": "1000" }); response.write(Buffer.alloc(10)); setTimeout(() => response.destroy(), 20); return; }
    response.writeHead(404); response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const folder = await mkdtemp(join(tmpdir(), "hermes-download-"));
  t.after(async () => { server.close(); await rm(folder, { recursive: true, force: true }); });
  const { http } = mainTransport(`http://127.0.0.1:${server.address().port}`, true);
  const target = join(folder, "big.zip.partial");
  const progress = [];
  const reply = await http.downloadFile("/v1/threads/t/attachments/big", "token", target, undefined, (done, total) => progress.push([done, total]));
  assert.deepEqual(reply, { status: 200, size });
  assert.ok(progress.length > 10, "progress arrives while the body streams");
  assert.ok(progress.every(([done, total], i) => total === size && (i === 0 || done > progress[i - 1][0])), "progress grows and carries the total");
  assert.deepEqual(progress.at(-1), [size, size]);
  const info = await stat(target);
  assert.equal(info.size, size);
  assert.equal(info.mode & 0o777, 0o600);
  const actual = createHash("sha256").update(await readFile(target)).digest("hex");
  assert.equal(actual, expected.digest("hex"));
  const cut = join(folder, "cut.partial");
  await assert.rejects(http.downloadFile("/v1/threads/t/attachments/cut", "token", cut));
  await assert.rejects(stat(cut), { code: "ENOENT" });
  const missing = join(folder, "missing.partial");
  assert.equal((await http.downloadFile("/v1/threads/t/attachments/missing", "token", missing)).status, 404);
  await assert.rejects(stat(missing), { code: "ENOENT" });
  assert.ok(seen.every((value) => value === "identity"), JSON.stringify(seen));
});

// Undici closes an idle connection after 4 s by default when the server sends no Keep-Alive
// hint (as through Cloudflare), so a prompt typed after a pause paid a new TLS handshake.
// The installed dispatcher keeps the connection for 60 s.
test("the main-process HTTP connection stays open across a pause longer than 4 s", async (t) => {
  const { createServer: createTcpServer } = await import("node:net");
  let connections = 0;
  const server = createTcpServer(socket => {
    connections++;
    let buffer = "";
    socket.on("data", chunk => {
      buffer += chunk;
      while (buffer.includes("\r\n\r\n")) {
        buffer = buffer.slice(buffer.indexOf("\r\n\r\n") + 4);
        socket.write("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\n\r\n{}");
      }
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); for (const s of sockets) s.destroy(); }));
  const sockets = new Set(); server.on("connection", s => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  if (process.env.HERMES_TEST_NO_KEEPALIVE !== "1") installHttpKeepAlive();
  const { http } = mainTransport(`http://127.0.0.1:${server.address().port}`, true);
  assert.equal((await http.request("GET", "/v1/capabilities", "test-token")).status, 200);
  await new Promise(resolve => setTimeout(resolve, 4_500));
  assert.equal((await http.request("GET", "/v1/capabilities", "test-token")).status, 200);
  assert.equal(connections, 1, "the second request reuses the first connection");
});

test("attachment uploads allow 100 MiB; workspace file writes keep 10 MiB", async (t) => {
  let bodies = 0;
  const server = createServer((request, response) => {
    let size = 0;
    request.on("data", chunk => { size += chunk.length; });
    request.on("end", () => { bodies++; response.writeHead(201, { "content-type": "application/json" }); response.end(JSON.stringify({ size })); });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { http } = mainTransport(`http://127.0.0.1:${server.address().port}`, true);
  const MiB = 1024 * 1024;
  const reply = await http.upload("/v1/threads/t/attachments", "token", "clip.mp4", new Uint8Array(100 * MiB));
  assert.equal(reply.status, 201); assert.equal(reply.body.size, 100 * MiB);
  await assert.rejects(http.upload("/v1/threads/t/attachments", "token", "clip.mp4", new Uint8Array(100 * MiB + 1)), /size is unsupported/);
  await assert.rejects(http.putBytes("/v1/channels/c/file?path=a.bin", "token", { "If-None-Match": "*" }, new Uint8Array(10 * MiB + 1)), /size is unsupported/);
  assert.equal(bodies, 1);
});

test("chunk uploads PUT raw bytes to a validated upload path only", async (t) => {
  const seen = [];
  const server = createServer((request, response) => {
    const parts = [];
    request.on("data", (part) => parts.push(part));
    request.on("end", () => {
      seen.push([request.method, request.url, request.headers.authorization, request.headers["content-type"], Buffer.concat(parts).length]);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ upload: { received: 5 } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { http } = mainTransport(`http://127.0.0.1:${server.address().port}`, true);
  const path = "/v1/threads/th_1/uploads/up_" + "a".repeat(32) + "?offset=0";
  const reply = await http.uploadChunk(path, "token", new Uint8Array(5));
  assert.equal(reply.status, 200); assert.equal(reply.body.upload.received, 5);
  assert.deepEqual(seen, [["PUT", path, "Bearer token", "application/octet-stream", 5]]);
  await assert.rejects(http.uploadChunk("/v1/threads/th_1/attachments", "token", new Uint8Array(5)), /Invalid upload path/);
  await assert.rejects(http.uploadChunk(path, "token", new Uint8Array(64 * 1024 * 1024 + 1)), /Chunk size/);
  assert.equal(seen.length, 1);
});
