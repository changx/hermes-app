import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

// Bridged Sessions (docs/external-chat.md) in real Chromium: the composer target, the merged sent row,
// the Reply button, a normal Session, a side chat of a bridged Session, and the sidebar mark.
test('Chromium: bridged Session composer target, merged sent rows, Reply and the sidebar mark', { skip: !process.env.HERMES_TEST_CHROME }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'external-chat-ui-'));
  try {
    const bundle = await build({ stdin: { resolveDir: new URL('../../../', import.meta.url).pathname, loader: 'tsx', contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import {DesktopShellView} from './apps/desktop/src/renderer/shell';
      import {NativeWorkspace} from './apps/desktop/src/renderer/native-workspace';
      const calls=[];let pick=1;
      window.hermesDesktop={getRuntimeInfo:()=>({platform:'linux',versions:{}}),getSnapshot:async()=>({}),
        loadLocalDrafts:async()=>({}),saveLocalDraft:async()=>{},
        sideFromMessage:async()=>({ok:true}),openSideChat:async()=>{},sendToMain:async()=>{},
        branchFromMessage:async()=>({ok:true}),messageSources:async()=>[],copyText:async()=>{},exportMessage:async()=>({ok:true,saved:false}),
        showContextMenu:async items=>{calls.push(['menu',items.map(i=>i.label)]);return items[pick].id},
        markResultRead:async(id,version,ref)=>{calls.push(['read',id,version,ref])},
        sendMessage:async input=>{calls.push(['send',input.text])},
        setContentBounds:async()=>{},newTab:async()=>{},selectThread:async()=>{},browserAction:async()=>{},openBrowser:async()=>{},activateTab:async()=>{},closeTab:async()=>{},
        setSidePanelBounds:async()=>{},listAutomations:async()=>({supported:false,automations:[],failed:[]})};
      const msg=(id,role,text,extra={})=>({id,role,text,toolCalls:[],attachments:[],createdAt:1700000000,...extra});
      const now=Date.now()/1000;
      const t=(id,title,extra={})=>({id,channelId:'p',title,markers:[],running:false,lastMessageAt:now-60,...extra});
      const external={source:'telegram',account:'jacob',chat_id:'975927515',chat_kind:'dm'};
      const chat=(id,ref,text)=>msg(id,'assistant',text,{displayKind:'final',refSeq:ref});
      const messages=[chat('c1',1,'#28 ← James: 离线消息 1  \\n#29 ← James: 离线消息 2'),
        msg('u1','user','v2 直发测试，不用回',{refSeq:2,clientMessageId:'m1',receiptId:'r1',receiptState:'completed',processing:'completed'}),
        msg('d1','assistant','✓ 已发送 #39',{displayKind:'direct',refSeq:3}),chat('c2',4,'#39 → Jacob: v2 直发测试，不用回'),
        chat('c3',5,'#40 ← James: v2 回复测试，收到了吗'),chat('c4',6,'#41 → Jacob: 收到了，v2 回复测试通过。'),
        chat('c5',7,'⚙ #40 · 结果：已回复 #41 · [side session](hermesapp://session/s1)'),
        msg('u2','user','附件',{refSeq:8,clientMessageId:'m2',receiptId:'r2',receiptState:'completed',processing:'completed'}),
        msg('d2','assistant','✗ 主话题暂不支持发送附件到 Telegram。文本没有发出。',{displayKind:'direct',refSeq:9})];
      const base={revision:1,phase:'connected',connectionState:'online',connectionLabel:'Online',channels:[{id:'p',name:'TG · jacob'}],selectedChannelId:'p',selectedThreadId:'t',interactions:[],canLoadOlder:false,messages,tabActive:true,
        supportsThreadBranch:true,supportsThreadSide:true,draftIdentity:'one',threads:[t('t','TG · James',{external}),t('n','Normal'),t('s1','Side: #40',{sideOf:{threadId:'t',anchorRefSeq:5}})]};
      const root=createRoot(document.getElementById('root'));
      const tick=(ms=0)=>new Promise(r=>setTimeout(r,ms));
      const labels=el=>[...el.querySelectorAll('button')].map(b=>b.getAttribute('aria-label'));
      const box=el=>{const b=el.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,mid:(b.top+b.bottom)/2,w:b.width,h:b.height}};
      const page=()=>({rows:[...document.querySelectorAll('.message')].map(m=>[m.className.includes('message-user')?'user':m.className.includes('message-final')?'final':'other',m.querySelector('.markdown-body,.message-content,p')?.textContent??m.textContent]),
        texts:[...document.querySelectorAll('.message')].map(m=>m.textContent),
        toolbars:[...document.querySelectorAll('.message-final .message-toolbar')].map(labels),
        target:document.querySelector('.composer-target')?{name:document.querySelector('.composer-target-name').textContent,account:document.querySelector('.composer-target-account').textContent,hint:document.querySelector('.composer-target').getAttribute('aria-label'),tooltip:document.querySelector('.composer-target').dataset.tooltip}:null,
        placeholder:document.querySelector('.composer textarea').placeholder,sendTitle:document.querySelector('.send-button').title,
        sent:[...document.querySelectorAll('.user-message-sent')].map(s=>[s.textContent,s.getAttribute('aria-label')])});
      (async()=>{const out={};try{
        // 1. A bridged Session.
        flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,threads:[t('t','TG · James',{external,completedUnread:true,resultVersion:7,resultRef:4}),base.threads[1],base.threads[2]]}}/>));await tick(60);
        out.bridged=page();
        { const list=document.querySelector('.message-list'); out.atEnd=list.scrollHeight-list.scrollTop-list.clientHeight<=2; out.scrolls=list.scrollHeight>list.clientHeight; }
        out.refs=[...document.querySelectorAll('.message')].map(m=>m.dataset.resultRef);
        const bar=document.querySelector('.composer-toolbar');
        out.layout={attach:box(bar.querySelector('.attach-button')),target:box(bar.querySelector('.composer-target')),send:box(bar.querySelector('.send-button')),bar:box(bar),icon:box(bar.querySelector('.composer-target svg')),
          iconColor:getComputedStyle(bar.querySelector('.composer-target svg')).color,sentSize:getComputedStyle(document.querySelector('.user-message-sent')).fontSize,timeSize:getComputedStyle(document.querySelector('.user-message-time .message-time')).fontSize};
        const field=document.querySelector('.composer textarea');
        const bars=()=>[...document.querySelectorAll('.message-final .message-toolbar')];
        // One message in the row: Reply fills the prefix. Several: a menu chooses.
        bars()[1].querySelector('[aria-label="Reply"]').click();await tick(40);
        out.reply1=field.value;out.replyFocus=document.activeElement===field;
        field.focus();document.execCommand('insertText',false,'收到');await tick(20);out.typed=field.value;
        bars()[0].querySelector('[aria-label="Reply"]').click();await tick(40);await tick(40);
        out.reply2=field.value;out.menuPopup=bars()[0].querySelector('[aria-label="Reply"]').getAttribute('aria-haspopup');
        out.cursor=[field.selectionStart,field.value.length];
        out.unreadBefore=calls.filter(c=>c[0]==='read').length;document.querySelector('.message-list').scrollTop=0;window.dispatchEvent(new Event('focus'));await tick(20);out.unread=calls.filter(c=>c[0]==='read');out.focused=document.hasFocus()&&document.visibilityState==='visible';
        // A search result that is the returned line (ref 4) opens at its sent row.
        flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,focusMessage:{refSeq:4,version:1}}}/>));await tick(60);
        out.focusBridged=[...document.querySelectorAll('.message-focused')].map(m=>m.dataset.resultRef);
        // 2. The same rows in a normal Session stay as they are.
        flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,selectedThreadId:'n'}}/>));await tick(40);
        out.normal=page();
        flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,selectedThreadId:'n',focusMessage:{refSeq:4,version:2}}}/>));await tick(60);
        out.focusNormal=[...document.querySelectorAll('.message-focused')].map(m=>m.dataset.resultRef);
        // 3. A side chat of a bridged Session talks to the agent.
        flushSync(()=>root.render(<DesktopShellView viewRole="tab" snapshot={{...base,selectedThreadId:'s1',sidePanel:true,messages:[msg('u','user','怎么回？',{refSeq:1}),chat('r',2,'#40 ← James: quoted in a reply')]}}/>));await tick(40);
        out.side=page();
        // 4. The sidebar.
        root.unmount();
        const root2=createRoot(document.getElementById('root'));
        flushSync(()=>root2.render(<NativeWorkspace snapshot={{...base,tabs:[{id:'tab1',kind:'session',threadId:'t',title:'TG · James'}],activeTabId:'tab1'}} draftThreads={new Set()} onEditLabels={()=>{}} onCreateProject={()=>{}} onProjectOptions={()=>{}} onSettings={()=>{}} overlayOpen={false}/>));await tick(60);
        const row=id=>document.querySelector('.channel-tree .tree-thread[data-thread-id="'+id+'"]');
        const mark=row('t').querySelector('.thread-external');
        out.sidebar={mark:mark?.getAttribute('aria-label'),role:mark?.getAttribute('role'),plain:!!row('n').querySelector('.thread-external'),markBox:box(mark),svg:box(mark.querySelector('svg')),color:getComputedStyle(mark).color,
          bridgedTitle:box(row('t').querySelector('.thread-title')),plainTitle:box(row('n').querySelector('.thread-title')),rowBox:box(row('t')),plainRow:box(row('n')),
          recents:[...document.querySelectorAll('#sidebar-recents-list .tree-thread')].map(b=>[b.querySelector('.thread-title').textContent,!!b.querySelector('.thread-external')])};
        out.calls=calls;
      }catch(error){out.error=String(error&&error.stack||error)}
      document.getElementById('results').textContent=JSON.stringify(out);})();
    ` }, bundle: true, minify: true, platform: 'browser', format: 'iife', write: false, define: { 'process.env.NODE_ENV': '"production"' } });
    const css = await readFile(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
    await writeFile(join(folder, 'bundle.js'), bundle.outputFiles[0].text);
    const file = join(folder, 'check.html');
    await writeFile(file, `<!doctype html><style>${css} html,body,#root{height:100%;margin:0}</style><div id="root"></div><pre id="results"></pre><script src="bundle.js"></script>`);
    const dom = execFileSync(process.env.HERMES_TEST_CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--window-size=1400,900', '--virtual-time-budget=6000', `--user-data-dir=${join(folder, 'profile')}`, '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 40000, maxBuffer: 4_000_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const raw = /<pre id="results">(.*?)<\/pre>/s.exec(dom)?.[1];
    assert.ok(raw, 'no results');
    const r = JSON.parse(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(r.error, undefined, r.error);
    if (process.env.HERMES_EXTERNAL_CHAT_DEBUG) console.log(JSON.stringify(r, null, 1));

    // 1. The composer names the chat and the account; the text field and the Send button say the same.
    assert.deepEqual(r.bridged.target, { name: 'To James on Telegram', account: 'as jacob',
      hint: 'Messages you send here go to James on Telegram, from the account jacob.', tooltip: 'Messages you send here go to James on Telegram, from the account jacob.' });
    assert.equal(r.bridged.placeholder, 'Message James on Telegram');
    assert.equal(r.bridged.sendTitle, 'Send to James on Telegram');
    // The target sits in the tool row, between the attach and Send buttons, on their line.
    const l = r.layout;
    assert.ok(l.target.left >= l.attach.right && l.target.right <= l.send.left && l.target.w > 100, JSON.stringify(l));
    assert.ok(Math.abs(l.target.mid - l.attach.mid) <= 1 && Math.abs(l.target.mid - l.send.mid) <= 1, JSON.stringify(l));
    assert.ok(l.icon.w === 14 && l.icon.h === 14 && l.icon.left >= l.target.left, JSON.stringify(l));
    assert.equal(l.iconColor, 'rgb(34, 158, 217)');
    assert.equal(l.sentSize, l.timeSize, 'the sent mark uses the time\'s size');

    // A sent input is one row: no answer row, no returned line. Its chat number shows beside the time.
    assert.equal(r.bridged.texts.some(text => text.includes('已发送')), false, 'the answer row is not shown');
    assert.equal(r.bridged.texts.filter(text => text.includes('v2 直发测试，不用回')).length, 1, 'the sent text shows once');
    assert.equal(r.bridged.texts.length, 7, JSON.stringify(r.bridged.texts));
    assert.deepEqual(r.bridged.sent, [['#39', 'Sent as message 39']]);
    assert.deepEqual(r.refs, ['1', '2', '5', '6', '7', '8', '9']);
    assert.ok(r.bridged.texts.some(text => text.includes('暂不支持发送附件')), 'a failed send keeps its answer');
    // Chat rows have Reply and never Retry; the record line has no Reply.
    assert.deepEqual(r.bridged.toolbars, [['Reply', 'Side chat', 'Branch', 'Copy', 'Export'], ['Reply', 'Side chat', 'Branch', 'Copy', 'Export'], ['Reply', 'Side chat', 'Branch', 'Copy', 'Export'], ['Side chat', 'Branch', 'Copy', 'Export']]);
    assert.equal(r.reply1, '#40 '); assert.equal(r.replyFocus, true);
    assert.equal(r.typed, '#40 收到');
    assert.deepEqual(r.calls.filter(c => c[0] === 'menu'), [['menu', ['#28 James: 离线消息 1', '#29 James: 离线消息 2']]]);
    assert.equal(r.reply2, '#29 收到', 'a new reply replaces the earlier prefix and keeps the text');
    assert.equal(r.menuPopup, 'menu');
    assert.deepEqual(r.cursor, [6, 6]);
    assert.deepEqual(r.calls.filter(c => c[0] === 'send'), [], 'Reply never sends');
    // The unread result is the returned line (ref 4), which is not shown: it counts as read at its sent row.
    // The observer and the focus event can both report the row; each report names the hidden result.
    if (r.focused) assert.deepEqual([...new Set(r.unread.map(c => JSON.stringify(c)))], [JSON.stringify(['read', 't', 7, 4])]);

    assert.equal(r.atEnd, true, 'the Session opens at its latest message');
    assert.deepEqual(r.focusBridged, ['2'], 'a row that is not shown is found at its sent row');

    // 2. A normal Session: nothing changes.
    assert.equal(r.normal.target, null); assert.equal(r.normal.placeholder, 'Message Hermes'); assert.equal(r.normal.sendTitle, 'Send message');
    assert.equal(r.normal.texts.length, 9); assert.deepEqual(r.normal.sent, []);
    assert.ok(r.normal.texts.some(text => text.includes('✓ 已发送 #39')));
    assert.equal(r.normal.toolbars.flat().includes('Reply'), false);
    assert.equal(r.normal.toolbars.flat().includes('Retry'), false, 'the last row is a command answer');
    assert.deepEqual(r.focusNormal, ['4']);

    // 3. A side chat of a bridged Session: the agent's composer, no Reply.
    assert.equal(r.side.target, null); assert.equal(r.side.placeholder, 'Message Hermes');
    assert.deepEqual(r.side.toolbars, [['Send to main', 'Copy', 'Export', 'Retry']]);

    // 4. Sidebar: the bridged row carries the mark after its title; titles stay aligned.
    const s = r.sidebar;
    assert.equal(s.mark, 'Telegram chat'); assert.equal(s.role, 'img'); assert.equal(s.plain, false);
    assert.equal(s.color, 'rgb(34, 158, 217)');
    assert.ok(s.svg.w === 14 && s.svg.h === 14, JSON.stringify(s));
    assert.equal(Math.round(s.bridgedTitle.left), Math.round(s.plainTitle.left), 'the mark does not move the title');
    assert.ok(s.markBox.left >= s.bridgedTitle.right - 1 && s.markBox.right <= s.rowBox.right && Math.abs(s.markBox.mid - s.bridgedTitle.mid) <= 2, JSON.stringify(s));
    assert.equal(Math.round(s.rowBox.h), Math.round(s.plainRow.h), 'the row keeps its height');
    assert.deepEqual(s.recents.filter(row => row[0] === 'TG · James'), [['TG · James', true]]);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
