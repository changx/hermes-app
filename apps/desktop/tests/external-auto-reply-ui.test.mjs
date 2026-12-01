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
