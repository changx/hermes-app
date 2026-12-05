import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

// The auto-reply switch of a bridged Session (docs/external-chat.md) in real Chromium: its three states,
// a press, the wait for the new state, and the Sessions that never show it.
test('Chromium: the auto-reply switch shows on, off and paused, and a press asks the bridge to switch', { skip: !process.env.HERMES_TEST_CHROME }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'external-auto-reply-ui-'));
  try {
    const bundle = await build({ stdin: { resolveDir: new URL('../../../', import.meta.url).pathname, loader: 'tsx', contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {DesktopShellView} from './apps/desktop/src/renderer/shell';
      const calls=[];let settle=()=>{};let fail=false;
      window.hermesDesktop={getRuntimeInfo:()=>({platform:'linux',versions:{}}),getSnapshot:async()=>({}),
        loadLocalDrafts:async()=>({}),saveLocalDraft:async()=>{},messageSources:async()=>[],copyText:async()=>{},
        showContextMenu:async()=>undefined,markResultRead:async()=>{},sendMessage:async input=>{calls.push(['send',input.text])},
        switchAutoReply:on=>{calls.push(['switch',on]);return new Promise((resolve,reject)=>{settle=()=>fail?reject(new Error('no')):resolve()})},
        setContentBounds:async()=>{},newTab:async()=>{},selectThread:async()=>{},browserAction:async()=>{},openBrowser:async()=>{},activateTab:async()=>{},closeTab:async()=>{},
        setSidePanelBounds:async()=>{},listAutomations:async()=>({supported:false,automations:[],failed:[]})};
      const now=Date.now()/1000;
      const t=(id,title,extra={})=>({id,channelId:'p',title,markers:[],running:false,lastMessageAt:now-60,...extra});
      const external={source:'telegram',account:'jacob',chat_id:'975927515',chat_kind:'dm'};
      const auto=(state,extra={})=>({...external,auto_reply:{state,on_command:'/tg-reply on',off_command:'/tg-reply off',...extra}});
      const messages=[{id:'c1',role:'assistant',text:'#43 ← James: gocha u, how are u doin',toolCalls:[],attachments:[],createdAt:1700000000,displayKind:'final',refSeq:1}];
      const base={revision:1,phase:'connected',connectionState:'online',connectionLabel:'Online',channels:[{id:'p',name:'TG · jacob'}],selectedChannelId:'p',selectedThreadId:'t',interactions:[],canLoadOlder:false,messages,tabActive:true,draftIdentity:'one'};
      const root=createRoot(document.getElementById('root'));
      const tick=(ms=0)=>new Promise(r=>setTimeout(r,ms));
      const show=async(threads,extra={})=>{flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,threads,...extra}}/>));await tick(40)};
      const box=el=>{const b=el.getBoundingClientRect();return {left:b.left,right:b.right,mid:(b.top+b.bottom)/2,w:b.width,h:b.height}};
      const button=()=>document.querySelector('.composer-auto');
      const read=()=>{const b=button();if(!b)return null;const dot=getComputedStyle(b.querySelector('.composer-auto-dot'));
        return {mode:b.className.replace('composer-auto ','').replace('composer-auto-',''),label:b.querySelector('.composer-auto-label').textContent,until:b.querySelector('.composer-auto-until')?.textContent??null,
          pressed:b.getAttribute('aria-pressed'),hint:b.getAttribute('aria-label'),tooltip:b.dataset.tooltip,disabled:b.disabled,busy:b.getAttribute('aria-busy'),dot:dot.backgroundColor,text:b.textContent}};
      (async()=>{const out={};try{
        // 1. On.
        await show([t('t','TG · James',{external:auto('on')})]);
        out.on=read();
        const bar=document.querySelector('.composer-toolbar');
        out.layout={attach:box(bar.querySelector('.attach-button')),target:box(bar.querySelector('.composer-target')),auto:box(button()),send:box(bar.querySelector('.send-button'))};
        // A press asks for off; the button waits; the new state on the Thread row ends the wait.
        button().click();await tick(20);out.waiting=read();button().click();await tick(20);
        out.callsAfterPress=calls.slice();settle();await tick(20);out.afterAnswer=read();
        await show([t('t','TG · James',{external:auto('off')})]);
        out.off=read();
        // 2. Off: a press asks for on.
        button().click();await tick(20);settle();await tick(20);
        // 3. Paused: the end time shows; a press resumes.
        const until=Math.floor(now)+1500;out.untilClock=(d=>String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'))(new Date(until*1000));
        await show([t('t','TG · James',{external:auto('on',{paused_until:until})})]);
        out.paused=read();
        button().click();await tick(20);settle();await tick(20);
        // A pause that ends while the Session is open: the button changes by itself.
        await show([t('t','TG · James',{external:auto('on',{paused_until:Date.now()/1000+0.4})})]);
        out.endingBefore=read().mode;await tick(900);out.endingAfter=read().mode;
        // A failed request: the button is usable again at once.
        fail=true;button().click();await tick(20);settle();await tick(20);out.afterFailure=read();fail=false;
        // Offline: shown, not usable.
        await show([t('t','TG · James',{external:auto('on')})],{connectionState:'retrying'});
        out.offline=read().disabled;
        // 4. No switch: a binding without the state, a normal Session, a side chat of a bridged Session.
        await show([t('t','TG · James',{external})]);out.noState=[!!button(),!!document.querySelector('.composer-target')];
        await show([t('t','TG · James',{external:auto('on')}),t('n','Normal')],{selectedThreadId:'n'});out.normal=!!button();
        await show([t('t','TG · James',{external:auto('on')}),t('s','Side',{sideOf:{threadId:'t',anchorRefSeq:1}})],{selectedThreadId:'s',sidePanel:true});out.side=!!button();
        out.calls=calls;
      }catch(error){out.error=String(error&&error.stack||error)}
      document.getElementById('results').textContent=JSON.stringify(out);})();
    ` }, bundle: true, minify: true, platform: 'browser', format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
    const css = await readFile(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
    await writeFile(join(folder, 'bundle.js'), bundle.outputFiles[0].text);
    const file = join(folder, 'check.html');
    await writeFile(file, `<!doctype html><style>${css} html,body,#root{height:100%;margin:0}</style><div id="root"></div><pre id="results"></pre><script src="bundle.js"></script>`);
    const dom = execFileSync(process.env.HERMES_TEST_CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--window-size=1400,900', '--virtual-time-budget=8000', `--user-data-dir=${join(folder, 'profile')}`, '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 40000, maxBuffer: 4_000_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const raw = /<pre id="results">(.*?)<\/pre>/s.exec(dom)?.[1];
    assert.ok(raw, 'no results');
    const r = JSON.parse(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(r.error, undefined, r.error);
    if (process.env.HERMES_EXTERNAL_CHAT_DEBUG) console.log(JSON.stringify(r, null, 1));

    // On: a green dot, the state in words, and what a press does.
    const onHint = 'Auto-reply is on. The agent handles new messages in this chat. Click to turn auto-reply off.';
    assert.deepEqual(r.on, { mode: 'on', label: 'Auto-reply on', until: null, pressed: 'true', hint: onHint, tooltip: onHint, disabled: false, busy: 'false', dot: 'rgb(35, 134, 54)', text: 'Auto-reply on' });
    // The switch sits in the tool row after the target, before Send, on their line.
    const l = r.layout;
    assert.ok(l.auto.left >= l.target.right && l.auto.right <= l.send.left && l.target.left >= l.attach.right, JSON.stringify(l));
    assert.ok(Math.abs(l.auto.mid - l.target.mid) <= 1 && l.auto.h === l.target.h, JSON.stringify(l));
    // One press, one request; the button waits and a second press does nothing.
    assert.deepEqual(r.callsAfterPress, [['switch', false]]);
    assert.equal(r.waiting.disabled, true); assert.equal(r.waiting.busy, 'true'); assert.equal(r.waiting.mode, 'on', 'the state shown is the bridge\'s, never a guess');
    assert.equal(r.afterAnswer.disabled, true, 'the button waits for the new state after the request returns');
    // Off: a hollow grey dot.
    const offHint = 'Auto-reply is off. Nobody answers this chat for you. Click to turn auto-reply on.';
    assert.deepEqual(r.off, { mode: 'off', label: 'Auto-reply off', until: null, pressed: 'false', hint: offHint, tooltip: offHint, disabled: false, busy: 'false', dot: 'rgba(0, 0, 0, 0)', text: 'Auto-reply off' });
    // Paused: an amber dot and the end time; a press resumes.
    const pausedHint = `Auto-reply is paused until ${r.untilClock}, because you sent a message to this chat. Click to resume auto-reply now.`;
    assert.deepEqual(r.paused, { mode: 'paused', label: 'Auto-reply paused', until: `until ${r.untilClock}`, pressed: 'mixed', hint: pausedHint, tooltip: pausedHint, disabled: false, busy: 'false', dot: 'rgb(183, 121, 31)', text: `Auto-reply pauseduntil ${r.untilClock}` });
    assert.equal(r.endingBefore, 'paused'); assert.equal(r.endingAfter, 'on', 'a pause that ends shows as on without a new row');
    assert.equal(r.afterFailure.disabled, false); assert.equal(r.afterFailure.mode, 'on');
    assert.equal(r.offline, true);
    assert.deepEqual(r.calls, [['switch', false], ['switch', true], ['switch', true], ['switch', false]]);
    assert.deepEqual(r.noState, [false, true], 'a bridge that reports no state: the target shows, the switch does not');
    assert.equal(r.normal, false); assert.equal(r.side, false);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

// Reply modes (plugin thread_external_reply_modes): the switch names the mode and a press opens the native menu.
test('Chromium: with reply modes the switch names the mode, and a press opens the menu and asks for the chosen mode', { skip: !process.env.HERMES_TEST_CHROME }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'external-reply-modes-ui-'));
  try {
    const bundle = await build({ stdin: { resolveDir: new URL('../../../', import.meta.url).pathname, loader: 'tsx', contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {DesktopShellView} from './apps/desktop/src/renderer/shell';
      const calls=[];let answer=null;
      window.hermesDesktop={getRuntimeInfo:()=>({platform:'linux',versions:{}}),getSnapshot:async()=>({}),
        loadLocalDrafts:async()=>({}),saveLocalDraft:async()=>{},messageSources:async()=>[],copyText:async()=>{},markResultRead:async()=>{},sendMessage:async()=>{},
        showContextMenu:async items=>{calls.push(['menu',items]);return answer},
        switchAutoReply:async choice=>{calls.push(['switch',choice])},
        setContentBounds:async()=>{},newTab:async()=>{},selectThread:async()=>{},browserAction:async()=>{},openBrowser:async()=>{},activateTab:async()=>{},closeTab:async()=>{},
        setSidePanelBounds:async()=>{},listAutomations:async()=>({supported:false,automations:[],failed:[]})};
      const now=Date.now()/1000;
      const t=(id,title,extra={})=>({id,channelId:'p',title,markers:[],running:false,lastMessageAt:now-60,...extra});
      const modes=[{id:'off',label:'Off',command:'/tg-reply off'},{id:'decide',label:'When needed',command:'/tg-reply decide'},
        {id:'mentions',label:'When mentioned',command:'/tg-reply mentions'},{id:'all',label:'Every message',command:'/tg-reply all'}];
      const external={source:'telegram',account:'jacob',chat_id:'-5138185628',chat_kind:'group'};
      const auto=(state,mode,extra={})=>({...external,auto_reply:{state,on_command:'/tg-reply on',off_command:'/tg-reply off',mode,modes,...extra}});
      const base={revision:1,phase:'connected',connectionState:'online',connectionLabel:'Online',channels:[{id:'p',name:'TG · jacob'}],selectedChannelId:'p',selectedThreadId:'t',interactions:[],canLoadOlder:false,messages:[],tabActive:true,draftIdentity:'one'};
      const root=createRoot(document.getElementById('root'));
      const tick=(ms=0)=>new Promise(r=>setTimeout(r,ms));
      const show=async(ext)=>{flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,threads:[t('t','TG · core team',{external:ext})]}}/>));await tick(40)};
      const button=()=>document.querySelector('.composer-auto');
      const read=()=>{const b=button();return {mode:b.className.replace('composer-auto ','').replace('composer-auto-',''),label:b.querySelector('.composer-auto-label').textContent,
        popup:b.getAttribute('aria-haspopup'),pressed:b.getAttribute('aria-pressed'),hint:b.getAttribute('aria-label'),disabled:b.disabled}};
      (async()=>{const out={};try{
        await show(auto('on','decide'));out.decide=read();
        answer='reply-mode-3';button().click();await tick(20);out.afterChoice=read();out.callsAll=calls.splice(0);
        await show(auto('on','all'));out.all=read();
        answer=null;button().click();await tick(20);out.dismissed=read();out.callsNone=calls.splice(0);
        await show(auto('off','off'));out.off=read();
        const until=Math.floor(now)+1500;await show(auto('on','decide',{paused_until:until}));out.paused=read();
        answer='reply-mode-1';button().click();await tick(20);out.callsResume=calls.splice(0);
      }catch(error){out.error=String(error&&error.stack||error)}
      document.getElementById('results').textContent=JSON.stringify(out);})();
    ` }, bundle: true, minify: true, platform: 'browser', format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
    const css = await readFile(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
    await writeFile(join(folder, 'bundle.js'), bundle.outputFiles[0].text);
    const file = join(folder, 'check.html');
    await writeFile(file, `<!doctype html><style>${css} html,body,#root{height:100%;margin:0}</style><div id="root"></div><pre id="results"></pre><script src="bundle.js"></script>`);
    const dom = execFileSync(process.env.HERMES_TEST_CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--window-size=1400,900', '--virtual-time-budget=8000', `--user-data-dir=${join(folder, 'profile')}`, '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 40000, maxBuffer: 4_000_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const raw = /<pre id="results">(.*?)<\/pre>/s.exec(dom)?.[1];
    assert.ok(raw, 'no results');
    const r = JSON.parse(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(r.error, undefined, r.error);
    const hint = 'Assist is on: when needed. The agent prepares suggested replies; only you send them. Click to choose when the agent prepares replies.';
    assert.deepEqual(r.decide, { mode: 'on', label: 'Assist: when needed', popup: 'menu', pressed: null, hint, disabled: false });
    // The menu lists the bridge's modes with a check mark on the current one; the choice asks for that mode.
    assert.deepEqual(r.callsAll, [['menu', [{ id: 'reply-mode-0', label: 'Off', checked: false }, { id: 'reply-mode-1', label: 'When needed', checked: true },
      { id: 'reply-mode-2', label: 'When mentioned', checked: false }, { id: 'reply-mode-3', label: 'Every message', checked: false }]], ['switch', 'all']]);
    assert.equal(r.afterChoice.disabled, true, 'the button waits for the new state');
    assert.equal(r.all.label, 'Assist: every message');
    // A closed menu asks for nothing.
    assert.equal(r.callsNone.length, 1); assert.equal(r.callsNone[0][0], 'menu'); assert.equal(r.dismissed.disabled, false);
    assert.deepEqual(r.off, { mode: 'off', label: 'Assist off', popup: 'menu', pressed: null, hint: 'Assist is off. The agent prepares no replies for this chat. Click to choose when the agent prepares replies.', disabled: false });
    assert.equal(r.paused.mode, 'paused'); assert.equal(r.paused.label, 'Assist paused');
    // Paused: choosing the current mode asks for it again (which ends the pause).
    assert.deepEqual(r.callsResume.at(-1), ['switch', 'decide']);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

// Session lists: the plane of a bridged Session carries a badge with the chat's auto-reply state.
test('Chromium: the sidebar mark shows the auto-reply state of each bridged Session', { skip: !process.env.HERMES_TEST_CHROME }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'external-auto-reply-list-'));
  try {
    const bundle = await build({ stdin: { resolveDir: new URL('../../../', import.meta.url).pathname, loader: 'tsx', contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {NativeWorkspace} from './apps/desktop/src/renderer/native-workspace';
      window.hermesDesktop={getRuntimeInfo:()=>({platform:'linux',versions:{}}),getSnapshot:async()=>({}),loadLocalDrafts:async()=>({}),saveLocalDraft:async()=>{},
        showContextMenu:async()=>undefined,setContentBounds:async()=>{},newTab:async()=>{},selectThread:async()=>{},browserAction:async()=>{},openBrowser:async()=>{},activateTab:async()=>{},closeTab:async()=>{},
        setSidePanelBounds:async()=>{},listAutomations:async()=>({supported:false,automations:[],failed:[]})};
      const now=Date.now()/1000;
      const t=(id,title,extra={})=>({id,channelId:'p',title,markers:[],running:false,lastMessageAt:now-60,...extra});
      const external={source:'telegram',account:'jacob',chat_id:'975927515',chat_kind:'dm'};
      const auto=(state,extra={})=>({...external,auto_reply:{state,on_command:'/tg-reply on',off_command:'/tg-reply off',...extra}});
      const until=Math.floor(now)+1500;
      const threads=[t('on','TG · James',{external:auto('on')}),t('off','TG · core team',{external:auto('off')}),t('paused','TG · Frank',{external:auto('on',{paused_until:until})}),
        t('ending','TG · Ann',{external:auto('on',{paused_until:now+0.4})}),t('bare','TG · old bridge',{external}),t('plain','Normal')];
      const base={revision:1,phase:'connected',connectionState:'online',connectionLabel:'Online',channels:[{id:'p',name:'TG · jacob'}],selectedChannelId:'p',selectedThreadId:'plain',interactions:[],canLoadOlder:false,messages:[],tabActive:true,draftIdentity:'one',
        threads,tabs:[{id:'tab1',kind:'session',threadId:'plain',title:'Normal'}],activeTabId:'tab1'};
      const root=createRoot(document.getElementById('root'));
      const tick=(ms=0)=>new Promise(r=>setTimeout(r,ms));
      const box=el=>{const b=el.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,w:b.width,h:b.height}};
      const row=id=>document.querySelector('.channel-tree .tree-thread[data-thread-id="'+id+'"]');
      const read=id=>{const mark=row(id)?.querySelector('.thread-external');if(!mark)return null;const badge=mark.querySelector('.thread-external-badge');const style=badge&&getComputedStyle(badge);
        return {label:mark.getAttribute('aria-label'),role:mark.getAttribute('role'),cls:mark.className,badge:badge?{bg:style.backgroundColor,border:style.borderTopWidth+' '+style.borderTopColor,box:box(badge),hidden:badge.getAttribute('aria-hidden')}:null,mark:box(mark),svg:box(mark.querySelector('svg')),color:getComputedStyle(mark).color,title:box(row(id).querySelector('.thread-title')),rowBox:box(row(id))}};
      (async()=>{const out={};try{
        flushSync(()=>root.render(<NativeWorkspace snapshot={base} draftThreads={new Set()} onEditLabels={()=>{}} onCreateProject={()=>{}} onProjectOptions={()=>{}} onSettings={()=>{}} overlayOpen={false}/>));await tick(60);
        out.untilClock=(d=>String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'))(new Date(until*1000));
        for(const id of ['on','off','paused','bare','plain'])out[id]=read(id);
        out.endingBefore=read('ending').cls;await tick(900);out.endingAfter=read('ending');
        out.recents=[...document.querySelectorAll('#sidebar-recents-list .tree-thread')].map(b=>[b.dataset.threadId,b.querySelector('.thread-external')?.getAttribute('aria-label')??null]);
        // The state changes on the row: the mark follows.
        flushSync(()=>root.render(<NativeWorkspace snapshot={{...base,revision:2,threads:[t('on','TG · James',{external:auto('off')}),...threads.slice(1)]}} draftThreads={new Set()} onEditLabels={()=>{}} onCreateProject={()=>{}} onProjectOptions={()=>{}} onSettings={()=>{}} overlayOpen={false}/>));await tick(60);
        out.changed=read('on').label;
      }catch(error){out.error=String(error&&error.stack||error)}
      document.getElementById('results').textContent=JSON.stringify(out);})();
    ` }, bundle: true, minify: true, platform: 'browser', format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
    const css = await readFile(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
    await writeFile(join(folder, 'bundle.js'), bundle.outputFiles[0].text);
    const file = join(folder, 'check.html');
    await writeFile(file, `<!doctype html><style>${css} html,body,#root{height:100%;margin:0}</style><div id="root"></div><pre id="results"></pre><script src="bundle.js"></script>`);
    const dom = execFileSync(process.env.HERMES_TEST_CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--window-size=1400,900', '--virtual-time-budget=8000', `--user-data-dir=${join(folder, 'profile')}`, '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 40000, maxBuffer: 4_000_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const raw = /<pre id="results">(.*?)<\/pre>/s.exec(dom)?.[1];
    assert.ok(raw, 'no results');
    const r = JSON.parse(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(r.error, undefined, r.error);
    if (process.env.HERMES_EXTERNAL_CHAT_DEBUG) console.log(JSON.stringify(r, null, 1));

    // The text says the state; the badge colour shows it.
    assert.equal(r.on.label, 'Telegram chat, auto-reply on'); assert.equal(r.on.badge.bg, 'rgb(35, 134, 54)');
    assert.equal(r.off.label, 'Telegram chat, auto-reply off'); assert.equal(r.off.badge.bg, 'rgb(255, 255, 255)'); assert.match(r.off.badge.border, /^1(\.5)?px rgb\(138, 148, 163\)$/, 'a grey ring (1.5px, drawn as 1px at device pixel ratio 1)');
    assert.equal(r.paused.label, `Telegram chat, auto-reply paused until ${r.untilClock}`); assert.equal(r.paused.badge.bg, 'rgb(183, 121, 31)');
    for (const id of ['on', 'off', 'paused']) {
      const m = r[id];
      assert.equal(m.role, 'img'); assert.equal(m.badge.hidden, 'true'); assert.equal(m.color, 'rgb(34, 158, 217)', 'the plane keeps its colour');
      assert.ok(m.badge.box.w === 7 && m.badge.box.h === 7, JSON.stringify(m.badge));
      // The badge sits on the lower right corner of the plane, inside the row, clear of the title.
      assert.ok(m.badge.box.right > m.svg.right && m.badge.box.left < m.svg.right && m.badge.box.bottom > m.svg.bottom && m.badge.box.top < m.svg.bottom, JSON.stringify(m));
      assert.ok(m.badge.box.left >= m.title.right && m.badge.box.bottom <= m.rowBox.bottom && m.badge.box.right <= m.rowBox.right, JSON.stringify(m));
    }
    // A bridge that reports no state: the plane alone, as before. A normal Session: no mark.
    assert.deepEqual([r.bare.label, r.bare.badge, r.bare.cls], ['Telegram chat', null, 'thread-external']);
    assert.equal(r.plain, null);
    // A pause that ends while the list is shown changes the mark without a new row.
    assert.match(r.endingBefore, /thread-external-auto-paused/); assert.equal(r.endingAfter.label, 'Telegram chat, auto-reply on');
    assert.equal(r.changed, 'Telegram chat, auto-reply off');
    // Recents rows carry the same mark.
    assert.deepEqual(Object.fromEntries(r.recents).off, 'Telegram chat, auto-reply off');
    assert.equal(Object.fromEntries(r.recents).plain, null);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
