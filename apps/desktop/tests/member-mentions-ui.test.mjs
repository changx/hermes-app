import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const members = [
  { id: '1', name: 'Sir James', username: 'other', insert: '@other' },
  { id: '123', name: 'James Bond', username: 'atualu', insert: '@atualu' },
  { id: '456', name: '小梅', username: null, insert: '@小梅' },
  { id: '789', name: 'James Bond', username: null, insert: '@789' },
  ...Array.from({ length: 8 }, (_, i) => ({ id: String(1000 + i), name: 'Member ' + i, username: null, insert: '@' + (1000 + i) })),
];

test('members: desktop service capability projection, cache, silent failures and page-owned IPC routing', async () => {
  const bundle = await build({ stdin: { contents: "export { DesktopConnectionService } from './src/main/connection-service'; export { HermesClient } from '@hermes-app/client';", resolveDir: new URL('..', import.meta.url).pathname, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false });
  const mod = { exports: {} }; new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);
  const { DesktopConnectionService, HermesClient } = mod.exports;
  const calls = [];
  const sdk = new HermesClient({ token: () => 'paired-fixture', socket: {}, http: { request: async (...args) => {
    calls.push(args); return { status: 200, body: { members, updated_at: null } };
  } } });
  sdk.threads.set('t', { id: 't', project_id: 'p', title: 'TG · Team', archived: false, external: { source: 'telegram', account: 'jacob', chat_id: '-1', chat_kind: 'group' } });
  const service = new DesktopConnectionService(() => {}); service.connection = { id: 'fixture' }; service.client = sdk;
  assert.deepEqual(await service.externalMembers('t'), []); assert.equal(calls.length, 0);
  sdk.supportsExternalMembers = true;
  assert.equal(service.snapshot('t', false).supportsExternalMembers, true);
  assert.deepEqual(await service.externalMembers('t'), members); await service.externalMembers('t'); assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ['GET', '/v1/threads/t/external-members', 'paired-fixture']);
  sdk.externalMembers = async () => { throw Error('private transport diagnostic'); };
  assert.deepEqual(await service.externalMembers('t'), []);
  const src = path => readFile(new URL('../src/' + path, import.meta.url), 'utf8');
  assert.match(await src('preload/index.ts'), /externalMembers:.*desktop:external-members/);
  assert.match(await src('main/index.ts'), /handle\('desktop:external-members',[\s\S]*?threadId !== target\(event\)[\s\S]*?service\.externalMembers\(threadId\)/);
  assert.match(await src('main/connections.ts'), /r\.account\.service\.externalMembers\(r\.raw\)/);
});

test('Chromium: group @ menu keyboard/tap, caret, IME, refresh and main-Thread/capability gates', { skip: !process.env.HERMES_TEST_CHROME }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'member-mentions-ui-'));
  try {
    const bundle = await build({ stdin: { resolveDir: new URL('../../../', import.meta.url).pathname, loader: 'tsx', contents: `
      import React from 'react'; import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';
      import {DesktopShellView} from './apps/desktop/src/renderer/shell'; import {HermesClient} from './packages/client/src/index';
      const checks=[], sends=[], calls=[], timers=new Map(); let nextTimer=0, now=1000, fail=false, empty=false;
      const timeout=window.setTimeout.bind(window),clear=window.clearTimeout.bind(window);
      window.setTimeout=(fn,ms,...args)=>ms===300000?(timers.set(++nextTimer,fn),-nextTimer):timeout(fn,ms,...args);
      window.clearTimeout=id=>id<0?timers.delete(-id):clear(id);Date.now=()=>now;
      const members=${JSON.stringify(members)};
      const sdk=new HermesClient({token:()=> 'paired-fixture',socket:{},http:{request:async(method,path,token)=>{
        calls.push([method,path,token]);if(fail)throw Error('private failure');return {status:200,body:{members:empty?[]:members,updated_at:null}};
      }}});sdk.supportsExternalMembers=true;
      window.hermesDesktop={getRuntimeInfo:()=>({platform:'linux',versions:{}}),getSnapshot:async()=>({}),loadLocalDrafts:async()=>({}),saveLocalDraft:async()=>{},messageSources:async()=>[],markResultRead:async()=>{},
        externalMembers:async id=>(await sdk.externalMembers(id)).members, sendMessage:async value=>sends.push(value.text),
        setContentBounds:async()=>{},newTab:async()=>{},selectThread:async()=>{},browserAction:async()=>{},openBrowser:async()=>{},activateTab:async()=>{},closeTab:async()=>{},
        setSidePanelBounds:async()=>{},listAutomations:async()=>({supported:false,automations:[],failed:[]})};
      const external={source:'telegram',account:'jacob',chat_id:'-1',chat_kind:'group'};
      const thread={id:'t',channelId:'p',title:'TG · Team',markers:[],running:false,external};
      const base={revision:1,phase:'connected',connectionState:'online',connectionLabel:'Online',channels:[{id:'p',name:'TG · jacob'}],selectedChannelId:'p',selectedThreadId:'t',interactions:[],canLoadOlder:false,messages:[],tabActive:true,draftIdentity:'one',supportsExternalMembers:true,threads:[thread]};
      const root=createRoot(document.getElementById('root')),tick=(ms=20)=>new Promise(r=>timeout(r,ms));
      const expect=(actual,want,label)=>{if(JSON.stringify(actual)!==JSON.stringify(want))throw Error(label+': '+JSON.stringify(actual)+' != '+JSON.stringify(want));checks.push(label)};
      const show=async(extra={})=>{const t=extra.threads?.[0]??thread;sdk.threads.set(t.id,{id:t.id,project_id:'p',title:t.title,archived:false,external:t.external,side_of:t.sideOf});flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,...extra}}/>));await tick(40)};
      const field=()=>document.querySelector('.composer textarea'),rows=()=>[...document.querySelectorAll('.mention-menu [role=option]')];
      const type=async(text,caret=text.length)=>{const f=field();f.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(f,text);f.setSelectionRange(caret,caret);f.dispatchEvent(new Event('input',{bubbles:true}));f.dispatchEvent(new Event('select',{bubbles:true}));await tick()};
      const key=async(k,options={})=>{const e=new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...options});field().dispatchEvent(e);await tick();return e.defaultPrevented};
      (async()=>{const out={};try{
        await show();expect(calls.length,1,'fetch on group open');await type('@');expect(rows().length,8,'eight rows');expect(rows().slice(0,4).map(r=>r.textContent),['Sir James@other','James Bond@atualu','小梅','James Bond'],'server order and labels');
        const menu=document.querySelector('.mention-menu').getBoundingClientRect(),box=document.querySelector('.composer-box').getBoundingClientRect();expect(menu.bottom<=box.top,true,'compact list above composer');
        await type('@JAM');expect(rows().map(r=>r.textContent),['James Bond@atualu','James Bond','Sir James@other'],'prefix ranking and case folding');
        await key('ArrowUp');expect(rows().map(r=>r.getAttribute('aria-selected')),['false','false','true'],'up wraps');await key('ArrowDown');await key('ArrowDown');
        expect(await key('Enter'),true,'Enter consumed');expect(field().value,'@789 ','Enter uses server fallback insert');expect(sends.length,0,'Enter picks not sends');expect(rows().length,0,'pick closes');expect(field().selectionStart,5,'caret after inserted space');
        await type('#41 @ATu tail',8);await key('Tab');expect(field().value,'#41 @atualu  tail','Tab replaces active token preserving reply prefix and suffix');expect(field().selectionStart,12,'caret before preserved suffix');expect(document.activeElement===field(),true,'focus retained');
        await type('@小');rows()[0].dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}));rows()[0].click();await tick();expect(field().value,'@小梅 ','click no username');expect(sends.length,0,'click never sends');
        await type('@James B');expect(rows().length,2,'display name with spaces');await type('@James nope');expect(rows().length,0,'unmatched space closes');await type('@James\\n');expect(rows().length,0,'newline closes');await type('mail@J');expect(rows().length,0,'not inside email');
        await type('@');await key('Escape');expect(rows().length,0,'Escape closes');await key('ArrowDown');expect(rows().length,0,'dismissed stays closed');await type('@a');expect(rows().length>0,true,'text edit reopens');
        expect(await key('Enter',{isComposing:true}),false,'IME Enter not consumed');expect(sends.length,0,'IME Enter does not send');await type('plain');await key('Enter');expect(sends,['plain'],'ordinary Enter still sends');
        for(const [label,extra] of [['old server',{supportsExternalMembers:false}],['DM',{threads:[{...thread,external:{...external,chat_kind:'dm'}}]}],['normal',{threads:[{...thread,external:undefined}]}],['side chat',{threads:[{...thread,sideOf:{threadId:'parent',anchorRefSeq:1}}]}],['side panel',{sidePanel:true}],['hidden tab',{tabActive:false}]]){await show(extra);await type('@');expect(rows().length,0,label+' no menu');expect(calls.length,1,label+' no fetch')}
        await show();await type('@');expect(rows().length,8,'reopen uses cache');expect(calls.length,1,'cache prevents redundant GET');
        now+=300000;fail=true;const fire=async()=>{const jobs=[...timers.values()];timers.clear();for(const job of jobs)job();await tick(40)};await fire();expect(calls.length,2,'refresh at five minutes');expect(rows().length,0,'failure silent no menu');expect(document.querySelector('[role=alert]'),null,'no failure banner');
        now+=300000;fail=false;empty=true;await fire();expect(rows().length,0,'empty result no menu');
        now+=300000;empty=false;await fire();expect(rows().length,8,'next refresh recovers');
        flushSync(()=>root.unmount());expect(timers.size,0,'refresh disposed on unmount');
        out.checks=checks;out.calls=calls;out.sends=sends;
      }catch(error){out.error=String(error.stack||error);out.checks=checks}document.getElementById('results').textContent=JSON.stringify(out)})();
    ` }, bundle: true, minify: true, platform: 'browser', format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
    const css = await readFile(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
    await writeFile(join(folder, 'bundle.js'), bundle.outputFiles[0].text);
    const file = join(folder, 'check.html');
    await writeFile(file, `<!doctype html><style>${css} html,body,#root{height:100%;margin:0}</style><div id="root"></div><pre id="results"></pre><script src="bundle.js"></script>`);
    const dom = execFileSync(process.env.HERMES_TEST_CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--window-size=1400,900', '--virtual-time-budget=6000', `--user-data-dir=${join(folder, 'profile')}`, '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 40000, maxBuffer: 8_000_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const raw = /<pre id="results">(.*?)<\/pre>/s.exec(dom)?.[1]; assert.ok(raw, 'no results');
    const result = JSON.parse(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(result.error, undefined, result.error);
    assert.ok(result.checks.includes('refresh disposed on unmount'));
    assert.deepEqual(result.sends, ['plain']); assert.equal(result.calls.length, 4);
    assert.ok(result.calls.every(call => call[0] === 'GET' && call[1] === '/v1/threads/t/external-members' && call[2] === 'paired-fixture'));
  } finally { await rm(folder, { recursive: true, force: true }); }
});
