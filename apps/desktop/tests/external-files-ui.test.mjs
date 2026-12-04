import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

// Exercise the service and shared SDK together, including their common error type across the built-package boundary.
test('files: desktop service projects metadata, submits to the exact Thread, and returns only a user-facing failure', async () => {
  const bundle = await build({ stdin: { contents: "export { DesktopConnectionService } from './src/main/connection-service'; export { HermesClient } from '@hermes-app/client';", resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false });
  const mod = { exports: {} }; new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);
  const { DesktopConnectionService, HermesClient } = mod.exports;
  const calls = []; let refusal = false, transportFailure = false;
  const client = new HermesClient({ token: () => 'fixture', socket: { connect: async () => { throw Error('unused'); } }, http: { request: async (method, path, token, body) => {
    calls.push([method, path, body]); if (transportFailure) throw Error('private diagnostic');
    return { status: 202, body: { receipt: { id: 'rc_file', state: 'completed', replies: refusal ? ['✗ File expired'] : ['✓ Saved'] } } };
  } } });
  const files = [{ key: '41', name: 'report.pdf', size: 100, state: 'remote', command: '/tg-file 41' }];
  client.threads.set('t', { id: 't', project_id: 'p', title: 'TG · James', archived: false, external: { source: 'telegram', account: 'jacob', chat_id: '1', chat_kind: 'dm' } });
  client.messages.set('t', [{ id: 'm', ref_seq: 1, role: 'assistant', text: 'file', files }]);
  const service = new DesktopConnectionService(() => {}); service.connection = { id: 'fixture' }; service.client = client; service.selectedThreadId = 't';
  assert.deepEqual(service.snapshot('t', false).messages[0].files, files);
  assert.equal(await service.fetchExternalFile('/tg-file 41', 't'), undefined);
  assert.equal(calls.length, 1); assert.equal(calls[0][1], '/v1/threads/t/messages');
  assert.match(calls[0][2].client_message_id, /^file_[a-f0-9-]+$/);
  assert.deepEqual({ ...calls[0][2], client_message_id: undefined }, { client_message_id: undefined, text: '/tg-file 41', automated: true, hidden: true });
  refusal = true;
  assert.equal(await service.fetchExternalFile('/tg-file 41', 't'), 'File expired');
  transportFailure = true;
  assert.equal(await service.fetchExternalFile('/tg-file 41', 't'), 'The file could not be downloaded. Try again.');
  const src = path => readFile(new URL('../src/' + path, import.meta.url), 'utf8');
  assert.match(await src('preload/index.ts'), /fetchExternalFile:.*desktop:fetch-external-file/);
  assert.match(await src('main/index.ts'), /service\.fetchExternalFile\(command, target\(event\)\)/);
  assert.match(await src('main/connections.ts'), /r\.account\.service\.fetchExternalFile\(command, r\.raw\)/);
});

test('Chromium: original-row file cards, hidden Download/Retry, optimistic state, errors and attached files without duplicates', { skip: !process.env.HERMES_TEST_CHROME }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'external-files-ui-'));
  try {
    const bundle = await build({ stdin: { resolveDir: new URL('../../../', import.meta.url).pathname, loader: 'tsx', contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {DesktopShellView} from './apps/desktop/src/renderer/shell';
      import {HermesClient} from './packages/client/src/index';import {externalFileFailure} from './packages/client/src/externalChat';
      const calls=[],requests=[];let complete=false,replies=['✓ Saved'];
      const sdk=new HermesClient({token:()=> 'fixture',socket:{connect:async()=>{throw Error('unused')}},http:{request:async(method,path,token,body)=>{
        requests.push([method,path,body]);return {status:method==='POST'?202:200,body:{receipt:{id:'rc_file',state:complete?'completed':'running',replies}}};
      }}});
      window.hermesDesktop={getRuntimeInfo:()=>({platform:'linux',versions:{}}),getSnapshot:async()=>({}),loadLocalDrafts:async()=>({}),saveLocalDraft:async()=>{},messageSources:async()=>[],copyText:async()=>{},
        showContextMenu:async()=>undefined,markResultRead:async()=>{},sendMessage:async input=>calls.push(['send',input.text]),
        fetchExternalFile:async command=>{calls.push(['fetch',command]);try{await sdk.fetchExternalFile('t',command,'file_'+calls.length)}catch(error){return externalFileFailure(error)}},
        previewAttachment:async id=>{calls.push(['preview',id])},downloadAttachment:async()=>{},
        setContentBounds:async()=>{},newTab:async()=>{},selectThread:async()=>{},browserAction:async()=>{},openBrowser:async()=>{},activateTab:async()=>{},closeTab:async()=>{},
        setSidePanelBounds:async()=>{},listAutomations:async()=>({supported:false,automations:[],failed:[]})};
      const external={source:'telegram',account:'jacob',chat_id:'1',chat_kind:'dm'};
      const thread={id:'t',channelId:'p',title:'TG · James',markers:[],running:false,external};
      sdk.threads.set('t',{...thread,project_id:'p',archived:false});
      const f={key:'41',name:'报价单.pdf',size:2411520,mime:'application/pdf',command:'/tg-file 41',state:'remote'};
      const other={...f,key:'42',name:'second.zip',command:'/tg-file 42'};
      const note={id:'att_note',name:'notes.txt',mime:'text/plain',size:20,state:'available'};
      let items=[f,other,{...f,key:'43',state:'fetching'},{...f,key:'44',state:'failed',error:'Download timed out'},{...f,key:'45',command:undefined}];
      const base={revision:1,phase:'connected',connectionState:'online',connectionLabel:'Online',channels:[{id:'p',name:'TG · jacob'}],selectedChannelId:'p',selectedThreadId:'t',interactions:[],canLoadOlder:false,tabActive:true,draftIdentity:'one'};
      const root=createRoot(document.getElementById('root')),tick=(ms=0)=>new Promise(r=>setTimeout(r,ms));
      const show=async(extra={},attachments=[note])=>{
        sdk.messages.set('t',[{id:'c1',ref_seq:1,role:'assistant',text:'file',files:items}]);
        const messages=[{id:'c1',role:'assistant',text:'#41 ← James: [file: 报价单.pdf · 2.3 MB]',toolCalls:[],attachments,files:items,displayKind:'final',refSeq:1}];
        flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,threads:[thread],messages,...extra}}/>));await tick(40);
      };
      const card=key=>document.querySelector('[data-file-key="'+key+'"]');
      const read=key=>{const c=card(key);return c&&{state:c.dataset.fileState,text:c.textContent,button:c.querySelector('button')?.textContent??null,disabled:c.querySelector('button')?.disabled??null,busy:c.getAttribute('aria-busy'),spinner:!!c.querySelector('.conversation-loading-spinner')}};
      (async()=>{const out={};try{
        await show();out.initial=items.map(f=>read(f.key));
        const message=document.querySelector('[data-result-ref="1"]');out.inOriginal=message.contains(card('41'));out.type=card('41').querySelector('.attachment-thumbnail small').textContent;
        card('41').querySelector('button').click();card('41')?.querySelector('button')?.click();await tick(20);out.optimistic=read('41');out.afterPress=calls.slice();out.other=read('42');
        complete=true;await tick(300);out.receiptOnly=read('41');
        await show();out.reread=read('41');
        items=[{...f,state:'fetching'},...items.slice(1)];await show();out.fetching=read('41');
        items=[{...f,state:'failed',error:'Download timed out'},...items.slice(1)];await show();out.failed=read('41');
        replies=['✗ File expired'];card('41').querySelector('button').click();await tick(20);out.refused=read('41');
        replies=['✓ Saved'];card('41').querySelector('button').click();await tick(20);out.retrying=read('41');
        // Another file's optimistic state survives the first file becoming attached.
        card('42').querySelector('button').click();await tick(20);
        const attachment={id:'att_report',name:f.name,mime:f.mime,size:f.size,state:'available'};
        items=[{...f,state:'attached',attachment_id:attachment.id},...items.slice(1)];await show({},[note,attachment]);
        out.attached={cards:document.querySelectorAll('.attachment-card').length,names:[...document.querySelectorAll('.attachment-name')].map(e=>e.textContent),actions:[...document.querySelector('.attachment-card').querySelectorAll('button')].map(e=>e.textContent),file:read('41'),other:read('42')};
        document.querySelector('.attachment-card button').click();await tick(20);
        await show({connectionState:'retrying'});out.offline=read('44').disabled;
        await show({threads:[{...thread,external:undefined}]});out.normal=document.querySelectorAll('.external-file-card').length;
        await show({threads:[{...thread,sideOf:{threadId:'main',anchorRefSeq:1}}],sidePanel:true});out.side=document.querySelectorAll('.external-file-card').length;
        items=undefined;await show();out.old=document.querySelectorAll('.external-file-card').length;out.oldAttachments=document.querySelectorAll('.attachment-card').length;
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
    assert.equal(r.inOriginal, true); assert.equal(r.type, 'PDF');
    assert.deepEqual(r.initial.map(c => [c.state, c.button]), [['remote', 'Download'], ['remote', 'Download'], ['fetching', null], ['failed', 'Retry'], ['too_large', null]]);
    assert.match(r.initial[0].text, /报价单.pdf.*2.3 MB/); assert.match(r.initial[3].text, /Download timed out/); assert.match(r.initial[4].text, /Too large for the App/);
    assert.deepEqual(r.afterPress, [['fetch', '/tg-file 41']]); assert.equal(r.optimistic.state, 'fetching'); assert.equal(r.optimistic.button, null); assert.equal(r.optimistic.spinner, true);
    assert.equal(r.other.button, 'Download'); assert.equal(r.receiptOnly.state, 'fetching'); assert.equal(r.reread.state, 'fetching'); assert.equal(r.fetching.spinner, true);
    assert.equal(r.failed.button, 'Retry'); assert.match(r.refused.text, /File expired/); assert.equal(r.refused.button, 'Retry'); assert.equal(r.retrying.state, 'fetching');
    assert.equal(r.attached.names.filter(name => name === '报价单.pdf').length, 4, 'one attached file plus the three remaining remote cards, no duplicate normal attachment');
    assert.deepEqual(r.attached.actions, ['Preview', 'Open externally', 'Save']); assert.equal(r.attached.file, null); assert.equal(r.attached.other.state, 'fetching');
    assert.equal(r.offline, true); assert.equal(r.normal, 0); assert.equal(r.side, 0); assert.equal(r.old, 0); assert.equal(r.oldAttachments, 1);
    assert.deepEqual(r.calls, [['fetch', '/tg-file 41'], ['fetch', '/tg-file 41'], ['fetch', '/tg-file 41'], ['fetch', '/tg-file 42'], ['preview', 'att_report']]);
    assert.equal(r.posts.length, 4);
    for (const [method, path, body] of r.posts) { assert.equal(path, '/v1/threads/t/messages'); assert.equal(body.automated, true); assert.equal(body.hidden, true); assert.equal('attachments' in body, false); }
  } finally { await rm(folder, { recursive: true, force: true }); }
});
