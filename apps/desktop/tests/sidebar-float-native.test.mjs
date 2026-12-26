// Floating sidebar and offline typing in real Electron (docs/desktop-sidebar-float.md).
// Run with HERMES_TEST_ELECTRON=1 under Linux/Xvfb. The pointer is the real X pointer (xdotool); transport is a controlled fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);

test('Electron: the pointer at the left edge floats the sidebar over the Session page; leaving hides it; typing works offline', { skip: !process.env.HERMES_TEST_ELECTRON, timeout: 120000 }, async () => {
  const root = new URL('..', import.meta.url).pathname, folder = await mkdtemp(join(tmpdir(), 'hermes-sidebar-float-'));
  try {
    await cp(join(root, 'dist'), join(folder, 'dist'), { recursive: true });
    const candidate = await build({ entryPoints: [join(root, 'src/main/index.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false,
      plugins: [{ name: 'test-only-exports', setup(builder) { builder.onLoad({ filter: /src\/main\/index\.ts$/ }, async args => ({ contents: await readFile(args.path, 'utf8') + '\nexport {service}; export const nativeTabsForTest=()=>tabs; export const floatForTest=()=>sidebarFloat;\n', loader: 'ts' })); } }] });
    await writeFile(join(folder, 'dist/main/index.cjs'), candidate.outputFiles[0].text);
    const harness = String.raw`
const {app,BrowserWindow}=require('electron'); const assert=require('node:assert/strict'); const path=require('node:path'); const {execFileSync}=require('node:child_process');
app.setPath('userData',path.join(__dirname,'user-data'));app.commandLine.appendSwitch('disable-gpu');
const {service:accounts,nativeTabsForTest,floatForTest}=require('./dist/main/index.cjs');
const service=accounts.primary, a='th_aaaaaaaa', b='th_bbbbbbbb', calls=[], pages=new Map(), local=new Map();
const rows=id=>Array.from({length:30},(_,i)=>({id:id+'_'+i,ref_seq:i+1,role:'assistant',text:'Controlled fixture '+id+' row '+(i+1)}));
const client={channels:new Map([['p',{id:'p',name:'Project Alpha'}]]),threads:new Map([[a,{id:a,project_id:'p',title:'Session A',running:false,last_message_at:Date.now()/1000}],[b,{id:b,project_id:'p',title:'Session B',running:false,last_message_at:Date.now()/1000-60}]]),
 messages:new Map(),receipts:new Map(),interactions:new Map(),attachments:new Map(),isCatalogueReady:true,
 isThreadAvailable(id){return this.threads.has(id);},page:id=>pages.get(id),releasePage(id){pages.delete(id);},
 acquirePage(id){if(!pages.has(id)){pages.set(id,{messages:client.messages,async openConversation(){client.messages.set(id,rows(id));service.changed();},async loadFullHistory(){}});}return pages.get(id);},
 // The network is gone: a send never answers.
 send(id,messageId,text){calls.push(['send',id,text]);return new Promise(()=>{});},
 close(){},async getAttachment(){return undefined;}};
service.initialize=async()=>{service.phase='connected';service.connectionState='online';service.connection={id:'a'.repeat(24),baseUrl:'https://controlled.example.test',token:'controlled-test-only'};service.client=client;service.selectedChannelId='p';
 service.outboxStore={async put(_c,value){calls.push(['outbox',value.text]);},async remove(){},async clear(){}};service.localDraftStore={async list(){return Object.fromEntries(local)},async put(_i,id,draft){local.set(id,structuredClone(draft));},async clear(){}};service.changed();};
const evaluate=(contents,code)=>Promise.race([contents.executeJavaScript(code,true),new Promise((_,reject)=>setTimeout(()=>reject(Error('Renderer timeout: '+code.slice(0,120))),8000))]);
async function until(check,label){console.log('CHECK '+label);const end=Date.now()+15000;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out: '+label);}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const pointer=(x,y)=>execFileSync('xdotool',['mousemove',String(Math.round(x)),String(Math.round(y))]);
const click=()=>execFileSync('xdotool',['click','1']);
// capturePage bitmaps are BGRA; the X screen grab is RGB.
const pixel=async(contents,x,y)=>[...(await contents.capturePage({x,y,width:1,height:1})).toBitmap()].slice(0,3).reverse().join(',');
const screenPixel=(x,y)=>execFileSync('import',['-window','root','-crop','1x1+'+Math.round(x)+'+'+Math.round(y),'-depth','8','txt:-'],{encoding:'utf8'}).match(/srgba?\((\d+),(\d+),(\d+)/).slice(1,4).join(',');
(async()=>{
 await app.whenReady();await until(()=>BrowserWindow.getAllWindows().length,'window');const window=BrowserWindow.getAllWindows()[0], shell=window.webContents;
 await until(()=>evaluate(shell,'!!document.querySelector(".native-workspace .tree-thread")'),'production workspace');
 window.setBounds({x:0,y:0,width:1280,height:820});
 const manager=nativeTabsForTest(), float=floatForTest();
 await evaluate(shell,'window.hermesDesktop.selectThread("'+a+'")');const tab=[...manager.tabs.values()][0],ac=tab.view.webContents;
 await until(()=>evaluate(ac,'!!document.querySelector(".message-list")'),'session A');
 // The sidebar is shown: the edge does nothing.
 const content=()=>window.getContentBounds();
 pointer(content().x+700,content().y+400);await pause(150);pointer(content().x+1,content().y+400);await pause(400);
 assert.equal(float.visible,false,'no float while the sidebar is shown');
 // Collapse it: the page reports the state, and the floating page loads hidden ahead of time.
 await evaluate(shell,'document.querySelector("[aria-label=\\"Collapse sidebar\\"]").click()');
 await until(()=>manager.atLeftEdge(ac),'Session page starts at the left edge');
 await until(()=>float.contents&&!float.contents.isLoading(),'floating page loaded');
 const width=await evaluate(shell,'parseInt(getComputedStyle(document.querySelector(".native-workspace")).getPropertyValue("--sidebar-width"))');
 const probe={x:Math.round(width/2),y:520};
 const before=screenPixel(content().x+probe.x,content().y+probe.y), sessionPixel=await pixel(ac,probe.x,probe.y-tab.view.getBounds().y);
 // A real pointer move to the left edge, over the Session page.
 pointer(content().x+400,content().y+400);await pause(150);pointer(content().x+1,content().y+400);
 await until(()=>float.visible,'the left edge floats the sidebar');
 const view=window.contentView.children.at(-1);
 assert.equal(view.webContents,float.contents,'the floating sidebar is the top view');
 assert.deepEqual(view.getBounds(),{x:0,y:0,width:width+16,height:content().height});
 assert.deepEqual(tab.view.getBounds().x,0,'the Session page keeps its place and size (no reflow)');
 const fc=float.contents;
 await until(()=>evaluate(fc,'document.querySelectorAll(".floating-sidebar .tree-thread").length>=2'),'floating sidebar lists the Sessions');
 const floatPixel=await pixel(fc,probe.x,probe.y);
 await until(()=>screenPixel(content().x+probe.x,content().y+probe.y)===floatPixel,'the screen shows the sidebar over the Session page');
 assert.notEqual(floatPixel,sessionPixel,'the probe point differs between the sidebar and the Session page');
 assert.equal(before,sessionPixel,'before the float, the screen showed the Session page there');
 // Hovering inside keeps it.
 pointer(content().x+60,content().y+300);await pause(500);assert.equal(float.visible,true,'stays while the pointer is over it');
 // A click on Session B in the floating sidebar opens it.
 const row=await evaluate(fc,'(()=>{const r=[...document.querySelectorAll(".floating-sidebar .tree-thread")].find(e=>e.textContent.includes("Session B")).getBoundingClientRect();return {x:r.x+20,y:r.y+r.height/2};})()');
 pointer(content().x+row.x,content().y+row.y);await pause(100);click();
 await until(()=>manager.tabs.get(manager.activeTabId)?.threadId===b,'a click in the floating sidebar opens Session B');
 // Session B opened in a new tab while the sidebar floats: its page goes below the floating sidebar.
 const bTab=manager.tabs.get(manager.activeTabId);
 assert.equal(float.visible,true,'the sidebar still floats after the click');
 assert.equal(window.contentView.children.at(-1).webContents,float.contents,'the floating sidebar stays the top view over the new tab');
 assert.ok(window.contentView.children.indexOf(bTab.view)<window.contentView.children.length-1,'the new tab is below the floating sidebar');
 await until(()=>evaluate(bTab.view.webContents,'!!document.querySelector(".message-list")'),'session B');
 await until(()=>screenPixel(content().x+probe.x,content().y+probe.y)===floatPixel,'the screen still shows the sidebar over the new tab');
 // Leaving hides it; the screen shows the Session page again.
 pointer(content().x+width+200,content().y+400);
 await until(()=>!float.visible,'leaving the sidebar hides it');
 const bc=manager.tabs.get(manager.activeTabId).view.webContents;
 await until(()=>evaluate(bc,'!!document.querySelector(".message-list")'),'session B');
 // Keep sidebar open: the floating page pins the main window's sidebar.
 pointer(content().x+400,content().y+400);await pause(150);pointer(content().x+1,content().y+400);
 await until(()=>float.visible,'the edge floats the sidebar again');
 await evaluate(fc,'document.querySelector("[aria-label=\\"Keep sidebar open\\"]").click()');
 await until(()=>evaluate(shell,'!document.querySelector(".native-workspace").classList.contains("sidebar-collapsed")'),'the sidebar is pinned');
 assert.equal(float.visible,false);
 // A dialog request from the floating page opens in the main window.
 await evaluate(shell,'document.querySelector("[aria-label=\\"Collapse sidebar\\"]").click()');
 await until(()=>manager.atLeftEdge(bc),'collapsed again');
 pointer(content().x+400,content().y+400);await pause(150);pointer(content().x+1,content().y+400);
 await until(()=>float.visible,'float for the rename request');
 await evaluate(fc,'window.hermesDesktop.sidebarCommand({kind:"rename",threadId:"'+a+'"})');
 await until(()=>evaluate(shell,'document.querySelector("[role=dialog] input")?.value==="Session A"'),'rename dialog for Session A in the main window');
 assert.equal(float.visible,false);
 await evaluate(shell,'[...document.querySelectorAll("[role=dialog] button")].find(e=>e.textContent==="Cancel").click()');
 await until(()=>evaluate(shell,'!document.querySelector("[role=dialog]")'),'dialog closed');
 // Only the floating page may send its commands; a Session page cannot.
 let refused=false;try{await evaluate(bc,'window.hermesDesktop.sidebarCommand({kind:"pin"})');}catch{refused=true;}assert.equal(refused,true,'a Session page cannot send sidebar commands');
 // Offline typing: the send never answers, the composer stays editable and empty, and new text can be typed.
 pointer(content().x+700,content().y+400);
 await evaluate(bc,'(()=>{const e=document.querySelector("[aria-label=Message]");e.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,"sent while offline");e.dispatchEvent(new Event("input",{bubbles:true}));})()');
 await evaluate(bc,'document.querySelector("[aria-label=\\"Send message\\"]").click()');
 await until(()=>calls.some(c=>c[0]==='outbox'&&c[1]==='sent while offline'),'saved on this device');
 await until(()=>calls.some(c=>c[0]==='send'),'network send started (never answers)');
 await until(()=>evaluate(bc,'(()=>{const e=document.querySelector("[aria-label=Message]");return !e.disabled&&e.value==="";})()'),'composer editable and empty while the send waits');
 bc.focus();await evaluate(bc,'document.querySelector("[aria-label=Message]").focus()');bc.insertText('typing goes on');
 await until(()=>evaluate(bc,'document.querySelector("[aria-label=Message]").value==="typing goes on"'),'typing while the send waits');
 // Edge sensitivity with the window away from the screen edge (docs/desktop-sidebar-float.md).
 window.setBounds({x:300,y:60,width:1100,height:820});await pause(300);
 await until(()=>manager.atLeftEdge(manager.tabs.get(manager.activeTabId).view.webContents),'moved window, Session page at the left edge');
 // A quick pass through the edge zone on the way back into the window: no float.
 pointer(content().x+500,content().y+400);await pause(150);pointer(content().x+2,content().y+400);await pause(20);pointer(content().x+500,content().y+400);
 await pause(400);assert.equal(float.visible,false,'a quick pass does not float the sidebar');
 // A fast move that jumps past the window's left side and stops there (an overshoot): the sidebar floats.
 pointer(content().x+500,content().y+300);await pause(150);pointer(content().x-25,content().y+300);
 await until(()=>float.visible,'an overshoot past the left side floats the sidebar');
 await pause(400);assert.equal(float.visible,true,'stays while the pointer rests just outside the window');
 pointer(content().x+700,content().y+300);await until(()=>!float.visible,'leaving hides it');
 // A move far left of the window (to another app): no float.
 pointer(content().x+500,content().y+300);await pause(150);pointer(content().x-250,content().y+300);
 await pause(800);assert.equal(float.visible,false,'far outside the window: no float');
 console.log('SIDEBAR_FLOAT_OK '+JSON.stringify({edgeFloats:true,topView:true,screenPixel:floatPixel,sessionPixel,before,clickOpensSession:true,leaveHides:true,pin:true,dialogInMainWindow:true,offlineTyping:true,quickPassIgnored:true,overshootFloats:true,farLeftIgnored:true}));app.exit(0);
})().catch(error=>{console.error(error.stack);app.exit(1)});
`;
    await writeFile(join(folder, 'harness.cjs'), harness);
    const output = execFileSync('xvfb-run', ['-a', '-s', '-screen 0 1600x1000x24', require('electron'), '--no-sandbox', join(folder, 'harness.cjs')], { encoding: 'utf8', timeout: 110000, env: process.env, maxBuffer: 2_000_000 });
    assert.match(output, /SIDEBAR_FLOAT_OK/); console.log(output.trim());
  } finally { await rm(folder, { recursive: true, force: true }); }
});
