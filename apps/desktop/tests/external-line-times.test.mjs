import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

// Bridged Sessions (docs/external-chat.md): each chat message of an external row shows its own time.
const css = await readFile(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
const at = (h, m, d = 14) => new Date(2026, 11, d, h, m).getTime() / 1000;
const message = (id, text, extra = {}) => ({ id, role: 'assistant', text, displayKind: 'final', refSeq: 1, createdAt: at(9, 30), toolCalls: [], attachments: [], ...extra });
const timed = message('ext', '#41 ← James: hi  \n#42 ← James: ' + '一段很长的消息，'.repeat(30) + '  \n#43 🗑 deleted',
  { lineTimes: { 41: at(9, 1), 42: at(8, 59, 13) } });
const plain = message('old', '#44 ← James: no times', { refSeq: 2 });
const snapshot = messages => ({ revision: 1, phase: 'connected', connectionState: 'online', channels: [{ id: 'c', name: 'TG · Jacob' }],
  threads: [{ id: 't', channelId: 'c', title: 'TG · James', lastMessageAt: at(9, 30) }], selectedChannelId: 'c', selectedThreadId: 't',
  messages, interactions: [], canLoadOlder: false });
const bundle = await build({ stdin: { resolveDir: new URL('..', import.meta.url).pathname, loader: 'tsx', contents: `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DesktopShellView } from './src/renderer/shell';
export const timed = renderToStaticMarkup(createElement(DesktopShellView, { snapshot: ${JSON.stringify(snapshot([timed]))} }));
export const plain = renderToStaticMarkup(createElement(DesktopShellView, { snapshot: ${JSON.stringify(snapshot([plain]))} }));
` }, bundle: true, platform: 'node', format: 'cjs', external: ['react', 'react/jsx-runtime', 'react-dom/server'], write: false });
const mod = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);

test('each chat message of a bridged row has its own time; the row time is not repeated', () => {
  const html = mod.exports.timed;
  assert.equal((html.match(/class="external-line"/g) || []).length, 3);
  const times = [...html.matchAll(/<time class="message-time external-line-time"[^>]*>([^<]+)<\/time>/g)].map(m => m[1]);
  assert.deepEqual(times, ['09:01', '12-13 08:59'], 'same day: time; another day: date and time; deletion: none');
  assert.match(html, /#41 ← James: hi/);
  assert.doesNotMatch(html, /agent-message-time/);
});

test('a row without line times stays one text with the row time', () => {
  const html = mod.exports.plain;
  assert.doesNotMatch(html, /external-line/);
  assert.match(html, /<div class="agent-message-time"><time class="message-time"[^>]*>09:30<\/time><\/div>/);
});

test('Chromium: each time sits right of its message on the first line, inside the message, and long text wraps beside it', { skip: !process.env.HERMES_TEST_CHROME }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'desktop-line-times-'));
  try {
    const file = join(folder, 'page.html');
    await writeFile(file, `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root">${mod.exports.timed}</div><pre id="results" hidden></pre><script>
      const rect = x => { const b = x.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
      const box = rect(document.querySelector('.message-final'));
      const rows = [...document.querySelectorAll('.external-line')].map(row => {
        const text = row.querySelector('.message-markdown'), time = row.querySelector('time');
        const range = document.createRange(); range.selectNodeContents(text); const first = range.getClientRects()[0];
        return { text: rect(text), time: time && rect(time), first: first && { top: first.top, bottom: first.bottom }, lines: Math.round(text.getBoundingClientRect().height / parseFloat(getComputedStyle(text.querySelector('p')).lineHeight)) };
      });
      document.getElementById('results').textContent = JSON.stringify({ box, rows });
    </script></body></html>`);
    const dom = execFileSync(process.env.HERMES_TEST_CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--window-size=1100,900', `--user-data-dir=${join(folder, 'profile')}`, '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 30000, maxBuffer: 4_000_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const { box, rows } = JSON.parse(/<pre id="results" hidden="">(.*?)<\/pre>/s.exec(dom)[1]);
    assert.equal(rows.length, 3);
    for (const row of rows.filter(r => r.time)) {
      assert.ok(row.time.left >= row.text.right, 'time right of the text');
      assert.ok(row.time.right <= box.right + 0.5, 'time inside the message');
      assert.ok(row.time.top < row.first.bottom && row.time.bottom > row.first.top, 'time on the first text line');
    }
    assert.ok(rows[1].lines > 1, 'the long message wraps beside its time');
    assert.ok(rows[0].text.bottom <= rows[1].text.top + 0.5 && rows[1].text.bottom <= rows[2].text.top + 0.5, 'messages keep their order without overlap');
  } finally { await rm(folder, { recursive: true, force: true }); }
});
