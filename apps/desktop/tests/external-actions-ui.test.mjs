import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

// Assist mode (tg-userbot docs/design.md §10.12): buttons on a suggested-reply card in a side chat, and the entry in the main Session.
const send = { key: 'send', label: 'Send to Telegram', command: '/tg-draft send 7', style: 'primary', state: 'ready' };
const drop = { key: 'drop', label: 'Dismiss', command: '/tg-draft drop 7', style: 'default', state: 'ready' };

test('actions: desktop service projects them, submits to the exact Thread, and returns only a user-facing failure', async () => {
  const bundle = await build({ stdin: { contents: "export { DesktopConnectionService } from './src/main/connection-service'; export { HermesClient } from '@hermes-app/client';", resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false });
  const mod = { exports: {} }; new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);
  const { DesktopConnectionService, HermesClient } = mod.exports;
  const calls = []; let refusal = false, transportFailure = false;
  const client = new HermesClient({ token: () => 'fixture', socket: { connect: async () => { throw Error('unused'); } }, http: { request: async (method, path, token, body) => {
    calls.push([method, path, body]); if (transportFailure) throw Error('private diagnostic');
    return { status: 202, body: { receipt: { id: 'rc_act', state: 'completed', replies: refusal ? ['✗ 建议 #7 已过时'] : ['✓ 已发送 #45'] } } };
  } } });
  client.threads.set('s', { id: 's', project_id: 'p', title: '自动处理 · James', archived: false, side_of: { thread_id: 't', anchor_ref_seq: 3 } });
  client.messages.set('s', [{ id: 'm', ref_seq: 9, role: 'assistant', text: '📝 建议回复 #7\n好的', actions: [send, drop] }]);
  const service = new DesktopConnectionService(() => {}); service.connection = { id: 'fixture' }; service.client = client; service.selectedThreadId = 's';
  assert.deepEqual(service.snapshot('s', false).messages[0].actions, [send, drop]);
  assert.equal(await service.runExternalAction('/tg-draft send 7', 's'), undefined);
  assert.equal(calls.length, 1); assert.equal(calls[0][1], '/v1/threads/s/messages');
  assert.match(calls[0][2].client_message_id, /^act_[a-f0-9-]+$/);
  assert.deepEqual({ ...calls[0][2], client_message_id: undefined }, { client_message_id: undefined, text: '/tg-draft send 7', automated: true, hidden: true });
  refusal = true;
  assert.equal(await service.runExternalAction('/tg-draft send 7', 's'), '建议 #7 已过时');
  transportFailure = true;
  assert.equal(await service.runExternalAction('/tg-draft send 7', 's'), 'That did not work. Try again.');
  assert.equal(await service.runExternalAction('/model x', 's'), 'That did not work. Try again.', 'an undeclared command is refused before any request');
  assert.equal(calls.length, 3);
  const src = path => readFile(new URL('../src/' + path, import.meta.url), 'utf8');
  assert.match(await src('preload/index.ts'), /runExternalAction:.*desktop:run-external-action/);
  assert.match(await src('main/index.ts'), /service\.runExternalAction\(command, target\(event\)\)/);
  assert.match(await src('main/connections.ts'), /r\.account\.service\.runExternalAction\(command, r\.raw\)/);
});

test('Chromium: card buttons in a side chat, one press at a time, server states, and the suggestion entry of the main Session', { skip: !process.env.HERMES_TEST_CHROME }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'external-actions-ui-'));
  try {
    const bundle = await build({ stdin: { resolveDir: new URL('../../../', import.meta.url).pathname, loader: 'tsx', contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {DesktopShellView} from './apps/desktop/src/renderer/shell';
      import {HermesClient} from './packages/client/src/index';import {externalActionFailure} from './packages/client/src/externalChat';
      const calls=[],requests=[];let complete=false,replies=['✓ 已发送 #45'];
      const sdk=new HermesClient({token:()=> 'fixture',socket:{connect:async()=>{throw Error('unused')}},http:{request:async(method,path,token,body)=>{
        requests.push([method,path,body]);return {status:method==='POST'?202:200,body:{receipt:{id:'rc_act',state:complete?'completed':'running',replies}}};
      }}});
      window.hermesDesktop={getRuntimeInfo:()=>({platform:'linux',versions:{}}),getSnapshot:async()=>({}),loadLocalDrafts:async()=>({}),saveLocalDraft:async()=>{},messageSources:async()=>[],copyText:async()=>{},
        showContextMenu:async()=>undefined,markResultRead:async()=>{},sendMessage:async input=>calls.push(['send',input.text]),
        runExternalAction:async command=>{calls.push(['run',command]);try{await sdk.runExternalAction('s',command,'act_'+calls.length)}catch(error){return externalActionFailure(error)}},
        openSideChat:async id=>{calls.push(['open',id])},switchAutoReply:async()=>{},
        setContentBounds:async()=>{},newTab:async()=>{},selectThread:async()=>{},browserAction:async()=>{},openBrowser:async()=>{},activateTab:async()=>{},closeTab:async()=>{},
        setSidePanelBounds:async()=>{},listAutomations:async()=>({supported:false,automations:[],failed:[]})};
      const side={id:'s',channelId:'p',title:'自动处理 · James',markers:[],running:false,sideOf:{threadId:'t',anchorRefSeq:1}};
      sdk.threads.set('s',{id:'s',project_id:'p',title:side.title,archived:false,side_of:{thread_id:'t',anchor_ref_seq:1}});
      const send=${JSON.stringify(send)},drop=${JSON.stringify(drop)};
      let actions=[send,drop];
      const base={revision:1,phase:'connected',connectionState:'online',connectionLabel:'Online',channels:[{id:'p',name:'TG · jacob'}],selectedChannelId:'p',interactions:[],canLoadOlder:false,tabActive:true,draftIdentity:'one',supportsThreadSide:true};
      const root=createRoot(document.getElementById('root')),tick=(ms=0)=>new Promise(r=>setTimeout(r,ms));
      const showSide=async(extra={})=>{
        sdk.messages.set('s',[{id:'c1',ref_seq:9,role:'assistant',text:'card',actions}]);
        const messages=[{id:'c1',role:'assistant',text:'📝 建议回复 #7 · 回复 #12\\n好的，周五前发你。',toolCalls:[],attachments:[],actions,displayKind:'final',refSeq:9}];
        flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,selectedThreadId:'s',sidePanel:true,threads:[side],messages,...extra}}/>));await tick(40);
      };
      const btn=key=>document.querySelector('[data-action-key="'+key+'"]');
      const read=key=>{const c=btn(key);return c&&{state:c.dataset.actionState,text:c.textContent,button:c.querySelector('button')?.textContent??null,disabled:c.querySelector('button')?.disabled??null,primary:!!c.querySelector('.external-action-primary'),spinner:!!c.querySelector('.conversation-loading-spinner'),alert:!!c.querySelector('[role=alert]')}};
      (async()=>{const out={};try{
        await showSide();out.initial=[read('send'),read('drop')];
        out.inCard=document.querySelector('[data-result-ref="9"]').contains(btn('send'));
        btn('send').querySelector('button').click();btn('send')?.querySelector('button')?.click();btn('drop').querySelector('button').click();await tick(20);
        out.pressed=[read('send'),read('drop')];out.afterPress=calls.slice();
        complete=true;await tick(300);out.receiptOnly=read('send');
        actions=[{...send,state:'running'},{...drop,state:'hidden'}];await showSide();out.running=[read('send'),read('drop')];
        actions=[{...send,state:'done',note:'已发送 #45'},{...drop,state:'hidden'}];await showSide();out.done=[read('send'),read('drop')];
        actions=[{...send,state:'failed',note:'发送失败：FloodWait'},drop];await showSide();out.failed=read('send');
        replies=['✗ 建议 #7 已过时'];btn('send').querySelector('button').click();await tick(40);out.refused=read('send');
        actions=[{...send,state:'hidden',note:'已过时：有了新的建议'},{...drop,state:'hidden'}];await showSide();out.stale=[read('send'),read('drop'),document.querySelectorAll('.external-action-button').length];
        actions=[send,drop];await showSide({connectionState:'retrying'});out.offline=read('send').disabled;
        // The main Session: the entry next to the Assist button, and the side-chat mark.
        const auto={state:'on',on_command:'/tg-reply on',off_command:'/tg-reply off',mode:'decide',modes:[{id:'off',label:'Off',command:'/tg-reply off'},{id:'decide',label:'When needed',command:'/tg-reply decide'}]};
        const main={id:'t',channelId:'p',title:'TG · James',markers:[],running:false,external:{source:'telegram',account:'jacob',chat_id:'1',chat_kind:'dm',auto_reply:{...auto,suggestion:{count:1,thread_id:'s'}}}};
        const lines=[{id:'l1',role:'assistant',text:'#12 ← James: 周五能交吗',toolCalls:[],attachments:[],displayKind:'final',refSeq:1}];
        flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,selectedThreadId:'t',threads:[main,side],messages:lines}}/>));await tick(40);
        const entry=document.querySelector('.composer-suggestion');
        out.entry=entry&&{text:entry.textContent,label:entry.getAttribute('aria-label'),afterAuto:entry.previousElementSibling?.classList.contains('composer-auto')};
        out.auto=document.querySelector('.composer-auto-label')?.textContent;
        out.mark=document.querySelector('.side-mark')?.textContent;out.markLabel=document.querySelector('.side-mark')?.getAttribute('aria-label');
        entry.click();await tick(20);
        flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,selectedThreadId:'t',threads:[{...main,external:{...main.external,auto_reply:{...auto,suggestion:{count:2,thread_id:'s'}}}},side],messages:lines}}/>));await tick(40);
        out.two=document.querySelector('.composer-suggestion')?.textContent;
        flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,selectedThreadId:'t',threads:[{...main,external:{...main.external,auto_reply:auto}},side],messages:lines}}/>));await tick(40);
        out.none=[document.querySelectorAll('.composer-suggestion').length,document.querySelector('.side-mark')?.textContent];
        out.calls=calls;out.posts=requests.filter(r=>r[0]==='POST');
      }catch(error){out.error=String(error&&error.stack||error)}document.getElementById('results').textContent=JSON.stringify(out);})();
    ` }, bundle: true, minify: true, platform: 'browser', format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
    const css = await readFile(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
    await writeFile(join(folder, 'bundle.js'), bundle.outputFiles[0].text);
    const file = join(folder, 'check.html');
    await writeFile(file, `<!doctype html><style>${css} html,body,#root{height:100%;margin:0}</style><div id="root"></div><pre id="results"></pre><script src="bundle.js"></script>`);
    const dom = execFileSync(process.env.HERMES_TEST_CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--window-size=1400,900', '--virtual-time-budget=5000', `--user-data-dir=${join(folder, 'profile')}`, '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 40000, maxBuffer: 4_000_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const raw = /<pre id="results">(.*?)<\/pre>/s.exec(dom)?.[1]; assert.ok(raw, 'no results');
    const r = JSON.parse(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.inCard, true);
    assert.deepEqual(r.initial.map(b => [b.state, b.button, b.disabled, b.primary]), [['ready', 'Send to Telegram', false, true], ['ready', 'Dismiss', false, false]]);
    assert.deepEqual(r.afterPress, [['run', '/tg-draft send 7']], 'a double click and a second button run nothing more');
    assert.deepEqual([r.pressed[0].state, r.pressed[0].disabled, r.pressed[0].spinner, r.pressed[1].disabled], ['running', true, true, true]);
    assert.equal(r.receiptOnly.state, 'running', 'the receipt alone does not end the wait; the server state does');
    assert.deepEqual([r.running[0].spinner, r.running[1]], [true, null]);
    assert.deepEqual([r.done[0].button, r.done[0].text, r.done[1]], [null, '已发送 #45', null]);
    assert.deepEqual([r.failed.button, r.failed.alert, /FloodWait/.test(r.failed.text)], ['Send to Telegram', true, true]);
    assert.deepEqual([r.refused.button, r.refused.disabled, /建议 #7 已过时/.test(r.refused.text)], ['Send to Telegram', false, true]);
    assert.deepEqual(r.stale, [{ state: 'hidden', text: '已过时：有了新的建议', button: null, disabled: null, primary: false, spinner: false, alert: false }, null, 0]);
    assert.equal(r.offline, true);
    assert.deepEqual(r.entry, { text: 'Suggested reply', label: 'Suggested reply. Open it in its side chat.', afterAuto: true });
    assert.equal(r.auto, 'Assist: when needed');
    assert.match(r.mark, /Suggested reply/); assert.match(r.markLabel, /suggested reply waiting/);
    assert.equal(r.two, '2 suggested replies');
    assert.equal(r.none[0], 0); assert.doesNotMatch(r.none[1], /Suggested reply/);
    assert.deepEqual(r.calls, [['run', '/tg-draft send 7'], ['run', '/tg-draft send 7'], ['open', 's']]);
    assert.equal(r.posts.length, 2);
    for (const [method, path, body] of r.posts) { assert.equal(path, '/v1/threads/s/messages'); assert.equal(body.automated, true); assert.equal(body.hidden, true); }
  } finally { await rm(folder, { recursive: true, force: true }); }
});
