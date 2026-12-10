import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { INITIAL_ROWS, MORE_ROWS, NEAR_TOP_VIEWPORTS, TARGET_CONTEXT_ROWS, earlierStart, nearTop, targetStart, windowStart } from '../../../packages/client/src/timelineWindow.ts';

test('windowStart: latest rows, pinned row, removed pin and all rows', () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({ id: 'm' + i }));
  const ws = (list, window, thread, previous) => windowStart(list, row => row.id, window, thread, previous);
  assert.equal(ws(rows, { thread: '' }, 't', 0), 200 - INITIAL_ROWS);
  assert.equal(ws(rows, { thread: 't' }, 't', 0), 200 - INITIAL_ROWS);
  assert.equal(ws(rows, { thread: 'other', id: 'm3' }, 't', 0), 200 - INITIAL_ROWS);
  assert.equal(ws(rows, { thread: 't', id: 'm70' }, 't', 0), 70);
  assert.equal(ws(rows, { thread: 't', id: 'gone' }, 't', 70), 70);
  assert.equal(ws(rows, { thread: 't', id: null }, 't', 70), 0);
  assert.equal(ws(rows.slice(0, 10), { thread: '' }, 't', 0), 0);
  assert.equal(earlierStart(70), 70 - MORE_ROWS);
  assert.equal(earlierStart(10), 0);
  assert.equal(targetStart(100, 150), undefined);
  assert.equal(targetStart(100, -1), undefined);
  assert.equal(targetStart(100, 40), 40 - TARGET_CONTEXT_ROWS);
  assert.equal(targetStart(100, 3), 0);
  assert.equal(nearTop(600 * NEAR_TOP_VIEWPORTS - 1, 600), true);
  assert.equal(nearTop(600 * NEAR_TOP_VIEWPORTS, 600), false);
  assert.equal(nearTop(0, 0), false, 'an unmeasured viewport mounts nothing');
});

test('Chromium: a long Session mounts the latest rows, then earlier rows near the top without moving the reader', { skip: !process.env.HERMES_TEST_CHROME }, async () => {
  const bundle = await build({ stdin: { resolveDir: new URL('..', import.meta.url).pathname, loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { DesktopShellView } from './src/renderer/shell';
    import { showAllRows, INITIAL_ROWS } from './src/renderer/timeline-window';
    window.hermesDesktop={sendMessage:async()=>{},getRuntimeInfo:()=>({viewRole:'tab'})};
    const checks=[];
    const ensure=(name,value,detail='')=>{if(!value)throw Error(name+' '+detail);checks.push(name);};
    const wait=()=>new Promise(resolve=>setTimeout(resolve,80));
    const message=(i,role=i%2?'assistant':'user')=>({id:'m'+i,refSeq:i+1,role,displayKind:role==='assistant'?'final':undefined,text:'Message '+i+'\\\\n\\\\n'+'Wrapped content. '.repeat(20+(i%5)*8),toolCalls:[],attachments:[]});
    const base={phase:'connected',tabActive:true,channels:[],threads:[{id:'t',running:false}],selectedThreadId:'t',interactions:[],canLoadOlder:false,loadingMessages:false};
    let snapshot={...base,messages:[],loadingMessages:true};
    const root=createRoot(document.getElementById('root'));
    const render=()=>flushSync(()=>root.render(<DesktopShellView snapshot={snapshot}/>));
    const list=()=>document.querySelector('.message-list');
    const mounted=()=>document.querySelectorAll('.timeline-entry').length;
    const gap=()=>list().scrollHeight-list().clientHeight-list().scrollTop;
    const scrollTo=y=>{list().scrollTop=y;list().dispatchEvent(new Event('scroll',{bubbles:true}));};
    const top=id=>document.querySelector('[data-result-ref="'+id+'"]')?.getBoundingClientRect().top;
    (async()=>{try {
      render();await wait();
      const all=Array.from({length:300},(_,i)=>message(i));
      snapshot={...snapshot,loadingMessages:false,messages:all};render();await wait();
      ensure('opens with the latest rows only',mounted()===INITIAL_ROWS,String(mounted()));
      ensure('opens at the latest message',Math.abs(gap())<1);
      ensure('the latest row is mounted',!!document.querySelector('[data-result-ref="300"]'));
      // Live row at the end while following: the start stays, the page follows.
      snapshot={...snapshot,messages:[...snapshot.messages,message(300)]};render();await wait();
      ensure('a new row at the end is added',mounted()===INITIAL_ROWS+1,String(mounted()));
      ensure('following continues',Math.abs(gap())<1);
      // Read upward: earlier rows mount near the top and the row under the reader stays in place.
      const anchorRef=document.querySelectorAll('[data-result-ref]')[2].getAttribute('data-result-ref');
      scrollTo(Math.floor(list().clientHeight/3));await wait();
      const before=top(anchorRef);
      ensure('earlier rows mount near the top',mounted()>INITIAL_ROWS+1,String(mounted()));
      await wait();
      ensure('reading position holds after mounting',Math.abs(top(anchorRef)-before)<2,before+' -> '+top(anchorRef));
      ensure('not following after reading upward',gap()>1);
      for(let step=0;step<20&&mounted()<301;step++){scrollTo(0);await wait();}
      ensure('the reader reaches the first message',mounted()===301 && !!document.querySelector('[data-result-ref="1"]'),String(mounted()));
      // A new Session view opens with the latest rows again.
      root.render(null);await wait();
      snapshot={...base,messages:all.slice(0,10)};render();await wait();
      ensure('a short Session mounts every row',mounted()===10,String(mounted()));
      root.render(null);await wait();
      snapshot={...base,messages:all};render();await wait();
      ensure('reopening mounts the latest rows',mounted()===INITIAL_ROWS,String(mounted()));
      // Find in page mounts all rows.
      flushSync(showAllRows);await wait();
      ensure('find mounts every row',mounted()===300,String(mounted()));
      // A search result opens an early message: its rows mount and it scrolls into view.
      root.render(null);await wait();
      snapshot={...base,messages:all};render();await wait();
      snapshot={...snapshot,focusMessage:{refSeq:6,version:1}};render();await wait();await wait();
      const target=document.querySelector('[data-result-ref="6"]');
      const box=target?.getBoundingClientRect(),view=list().getBoundingClientRect();
      ensure('a focused early message is mounted and visible',!!box&&box.bottom>view.top&&box.top<view.bottom);
      document.getElementById('results').textContent=JSON.stringify({ok:true,checks});root.unmount();
    }catch(error){document.getElementById('results').textContent=JSON.stringify({ok:false,error:String(error),checks});}})();
  ` }, bundle: true, platform: 'browser', format: 'iife', write: false });
  const css = await readFile(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  const folder = await mkdtemp(join(tmpdir(), 'timeline-render-window-'));
  let chrome, socket;
  try {
    const file = join(folder, 'check.html');
    await writeFile(file, `<!doctype html><meta charset="utf-8"><style>${css}</style><div id="root"></div><pre id="results"></pre><script>${bundle.outputFiles[0].text}</script>`);
    chrome = spawn(process.env.HERMES_TEST_CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0', '--window-size=1000,900', `--user-data-dir=${join(folder, 'profile')}`, 'about:blank'], {stdio:['ignore','ignore','pipe']});
    const endpoint = await new Promise((resolve,reject)=>{
      let output='';const timer=setTimeout(()=>reject(Error('Chrome readiness timeout')),10000);
      chrome.stderr.on('data',chunk=>{output+=chunk;const match=/DevTools listening on (ws:\/\/[^\s]+)/.exec(output);if(match){clearTimeout(timer);resolve(match[1]);}});
      chrome.on('error',reject);
    });
    const targets=await (await fetch(new URL('/json/list',endpoint.replace('ws:','http:')))).json();
    socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
    let id=0;const pending=new Map();
    socket.on('message',bytes=>{const reply=JSON.parse(String(bytes));const waiter=pending.get(reply.id);if(waiter){pending.delete(reply.id);reply.error?waiter.reject(reply.error):waiter.resolve(reply.result);}});
    const call=(method,params={})=>new Promise((resolve,reject)=>{const key=++id;pending.set(key,{resolve,reject});socket.send(JSON.stringify({id:key,method,params}));});
    await call('Page.enable');
    const loaded=new Promise(resolve=>{const listener=bytes=>{if(JSON.parse(String(bytes)).method==='Page.loadEventFired'){socket.off('message',listener);resolve();}};socket.on('message',listener);});
    await call('Page.navigate',{url:pathToFileURL(file).href});await loaded;
    const evaluation=await call('Runtime.evaluate',{expression:`new Promise((resolve,reject)=>{const deadline=Date.now()+30000;const check=()=>{const text=document.getElementById('results')?.textContent;if(text)resolve(text);else if(Date.now()>deadline)reject(Error('Browser checks timed out'));else setTimeout(check,50);};check();})`,awaitPromise:true,returnByValue:true});
    const result=JSON.parse(evaluation.result?.value ?? 'null');
    assert.equal(result?.ok, true, JSON.stringify(result ?? evaluation));
    assert.equal(result.checks.length, 13);
  } finally { socket?.close();if(chrome){const exited=new Promise(resolve=>chrome.once('exit',resolve));chrome.kill();await exited;}await rm(folder, { recursive: true, force: true }); }
});
