// Browser tabs (docs/desktop-browser-tabs.md). Test transport/storage are fixtures.
// Test 1 runs the production main process, preloads and renderers; test 2 runs the production browser executor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);

const fixturePage = String.raw`const page=(url)=>'<!doctype html><meta charset="utf-8"><title>Fixture '+url+'</title><h1 id="page">Page '+url+'</h1>'
  +'<a id="blank" target="_blank" href="/child'+url.replace(/\W/g,'')+'" style="position:fixed;left:10px;top:80px;font-size:28px">Open child</a><input id="field" style="position:fixed;left:10px;top:160px">';`;

test('Electron: a Session browser has tabs in the sidebar and in its separate window', { skip: !process.env.HERMES_TEST_ELECTRON, timeout: 150000 }, async () => {
  const root = new URL('..', import.meta.url).pathname, folder = await mkdtemp(join(tmpdir(), 'hermes-browser-tabs-'));
  try {
    await cp(join(root, 'dist'), join(folder, 'dist'), { recursive: true });
    const bundle = await build({ entryPoints: [join(root, 'src/main/index.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false, plugins: [{ name: 'test-exports', setup(b) { b.onLoad({ filter: /src\/main\/index\.ts$/ }, async args => ({ contents: await readFile(args.path, 'utf8') + '\nexport {service}; export const sidebarForTest=()=>browser; export const tabsForTest=()=>tabs;', loader: 'ts' })); } }] });
    await writeFile(join(folder, 'dist/main/index.cjs'), bundle.outputFiles[0].text);
    await writeFile(join(folder, 'harness.cjs'), String.raw`
const {app,BrowserWindow}=require('electron');
const appWindows=()=>BrowserWindow.getAllWindows().filter(w=>w.isFocusable());const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path');
app.setPath('userData',path.join(__dirname,'user-data'));app.commandLine.appendSwitch('disable-gpu');
const {service:accounts,sidebarForTest,tabsForTest}=require('./dist/main/index.cjs');
const service=accounts.primary,a='th_aaaaaaaa',pages=new Map(),loads=[];let base;
${fixturePage}
const server=http.createServer((req,res)=>{loads.push(req.url);res.writeHead(200,{'Content-Type':'text/html'});res.end(page(req.url));});
const client={channels:new Map([['p',{id:'p',name:'Fixture project'}]]),threads:new Map([[a,{id:a,project_id:'p',title:'Session A',last_message_at:2}]]),messages:new Map(),receipts:new Map(),interactions:new Map(),attachments:new Map(),isCatalogueReady:true,supportsLatest:true,
 isThreadAvailable:id=>client.threads.has(id),page:id=>pages.get(id),releasePage(id){pages.delete(id);client.messages.delete(id);},acquirePage(id){if(!pages.has(id))pages.set(id,{messages:client.messages,async openConversation(){client.messages.set(id,[{id:'m-'+id,ref_seq:1,role:'assistant',text:'Hello',attachments:[]}]);service.changed();}});return pages.get(id);},close(){}};
service.initialize=async()=>{service.phase='connected';service.connectionState='online';service.connection={id:'a'.repeat(24),baseUrl:'https://controlled.example.test',token:'test-only-never-browser'};service.client=client;service.selectedChannelId='p';service.localDraftStore={async list(){return{}},async put(){},async clear(){}};service.changed();};
const evaluate=(contents,code)=>contents.executeJavaScript(code,true).catch(error=>{throw Error('Renderer script failed: '+code.slice(0,160)+' '+error.message)});
async function until(check,label){console.log('CHECK '+label);const end=Date.now()+12000;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out: '+label);}
const key=(contents,keyCode,modifiers)=>{contents.focus();contents.sendInputEvent({type:'keyDown',keyCode,modifiers});contents.sendInputEvent({type:'keyUp',keyCode,modifiers});};
const clickAt=async(contents,selector)=>{const p=await evaluate(contents,'(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()');
  contents.sendInputEvent({type:'mouseMove',...p});contents.sendInputEvent({type:'mouseDown',...p,button:'left',clickCount:1});contents.sendInputEvent({type:'mouseUp',...p,button:'left',clickCount:1});};
const strip=contents=>evaluate(contents,'[...document.querySelectorAll(".browser-tab")].map(t=>(t.classList.contains("active")?"*":"")+t.querySelector(".browser-tab-title").textContent).join("|")');
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;
 await app.whenReady();await until(()=>appWindows().length,'main window');const main=appWindows()[0],shell=main.webContents;
 await until(()=>evaluate(shell,'!!document.querySelector(".native-workspace")'),'workspace');
 const browser=sidebarForTest(),manager=tabsForTest();
 await evaluate(shell,'window.hermesDesktop.selectThread('+JSON.stringify(a)+')');await until(()=>manager.tabs.size===1,'session tab');const tab=[...manager.tabs.values()][0];
 await evaluate(shell,'window.hermesDesktop.openBrowser('+JSON.stringify(base+'/one')+')');await until(()=>browser.browsers.has(tab.id),'browser');
 const group=browser.browsers.get(tab.id),one=group.pages[0],webOne=one.view.webContents;
 await until(()=>webOne.getURL()===base+'/one'&&!webOne.isLoading(),'first page');
 await until(async()=>await strip(shell)==='*Fixture /one','tab strip shows one tab');
 // + opens a blank tab in front and the address field takes the typing.
 await evaluate(shell,'document.querySelector(".browser-tab-add").click()');
 await until(()=>group.pages.length===2&&group.active!==one,'new tab');const two=group.active;
 await until(async()=>await strip(shell)==='Fixture /one|*New tab','new blank tab in the strip');
 await until(()=>evaluate(shell,'document.activeElement?.getAttribute("aria-label")==="Browser address"'),'address field focused');
 await until(()=>two.view.getVisible()&&!one.view.getVisible(),'only the front tab shows');
 await evaluate(shell,'(()=>{const input=document.querySelector(".browser-toolbar input");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,'+JSON.stringify(base+'/two')+');input.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector(".browser-toolbar").requestSubmit();})()');
 await until(()=>two.view.webContents.getURL()===base+'/two'&&!two.view.webContents.isLoading(),'address opens in the new tab');
 assert.equal(webOne.getURL(),base+'/one','first tab keeps its page');
 await evaluate(webOne,'document.querySelector("#field").value="typed"');const oneLoads=loads.filter(u=>u==='/one').length;
 // Click a tab: it comes to the front, its page is live (no reload).
 await evaluate(shell,'document.querySelectorAll(".browser-tab [role=tab]")[0].click()');
 await until(()=>group.active===one&&one.view.getVisible()&&!two.view.getVisible(),'first tab in front');
 await until(()=>evaluate(shell,'document.querySelector(".browser-toolbar input").value==='+JSON.stringify(base+'/one')),'address follows the front tab');
 assert.equal(await evaluate(webOne,'document.querySelector("#field").value'),'typed');assert.equal(loads.filter(u=>u==='/one').length,oneLoads,'no reload');
 // A real click on a target=_blank link: a new tab right after its opener, in front.
 await clickAt(webOne,'#blank');
 await until(()=>group.pages.length===3&&group.pages[1]===group.active&&group.active.view.webContents.getURL()===base+'/childone','link opens a new tab after its opener');
 const child=group.active,childWeb=child.view.webContents;assert.equal(webOne.getURL(),base+'/one');assert.equal(appWindows().length,1,'no new window');
 await until(async()=>await strip(shell)==='Fixture /one|*Fixture /childone|Fixture /two','strip order');
 // Closing the front tab shows its right neighbour; the closed page is released.
 await evaluate(shell,'document.querySelector(".browser-tab.active .browser-tab-close").click()');
 await until(()=>childWeb.isDestroyed()&&group.pages.length===2&&group.active===two,'tab closed, neighbour in front');
 // Invalid tab requests are refused.
 await assert.rejects(evaluate(shell,'window.hermesDesktop.browserTab("evil")'),/Invalid browser action/);
 await assert.rejects(evaluate(shell,'window.hermesDesktop.browserTab("select","nope")'),/Browser tab unavailable/);
 // At most 20 tabs.
 for(let i=group.pages.length;i<20;i++)await evaluate(shell,'window.hermesDesktop.browserTab("new")');
 assert.equal(group.pages.length,20);await evaluate(shell,'window.hermesDesktop.browserTab("new")');
 assert.equal(group.pages.length,20,'no 21st tab');await until(()=>/20 tabs/.test(browser.state(tab.id).error||''),'limit explained');
 while(group.pages.length>2)await evaluate(shell,'window.hermesDesktop.browserTab("close",'+JSON.stringify(group.pages[group.pages.length-1].id)+')');
 // Separate window: all tabs move with the Session's browser, no reload.
 await evaluate(shell,'window.hermesDesktop.browserTab("select",'+JSON.stringify(one.id)+')');
 await evaluate(shell,'document.querySelector(".browser-sidebar .browser-mode-toggle").click()');
 await until(()=>group.window&&group.window.isVisible(),'separate window');const win=group.window,toolbar=win.webContents;
 assert.ok(group.pages.every(p=>win.contentView.children.includes(p.view)&&!main.contentView.children.includes(p.view)),'every tab moved');
 assert.equal(loads.filter(u=>u==='/one').length,oneLoads,'no reload');
 await until(async()=>await strip(toolbar)==='*Fixture /one|Fixture /two','window shows the tabs');
 await until(()=>one.view.getVisible()&&!two.view.getVisible(),'front tab shows in the window');
 await assert.rejects(evaluate(toolbar,'window.hermesDesktop.newTab()'),/Browser window action unavailable/);
 // Ctrl+Tab, Ctrl+T and Ctrl+W act on this window's tabs only.
 key(webOne,'Tab',['control']);await until(()=>group.active===two&&two.view.getVisible()&&!one.view.getVisible(),'Ctrl+Tab next tab');
 key(two.view.webContents,'T',['control']);await until(()=>group.pages.length===3,'Ctrl+T new tab');assert.equal(manager.tabs.size,1,'no new chat tab');
 const thirdWeb=group.active.view.webContents;key(toolbar,'W',['control']);await until(()=>thirdWeb.isDestroyed()&&group.pages.length===2,'Ctrl+W closes the front tab');
 assert.equal(win.isDestroyed(),false);assert.equal(manager.tabs.size,1);
 await evaluate(toolbar,'document.querySelector(".browser-tab.active .browser-tab-close").click()');await until(()=>group.pages.length===1,'close button in the window');
 key(webOne,'W',['control']);await until(()=>win.isDestroyed()&&!browser.browsers.has(tab.id)&&webOne.isDestroyed(),'Ctrl+W on the last tab closes the window');
 assert.equal(manager.tabs.has(tab.id),true,'conversation stays');
 // Closing the browser closes all its tabs.
 await evaluate(shell,'window.hermesDesktop.setBrowserMode("sidebar")');
 await evaluate(shell,'window.hermesDesktop.openBrowser('+JSON.stringify(base+'/again')+')');await until(()=>browser.browsers.has(tab.id),'reopened');
 await evaluate(shell,'window.hermesDesktop.browserTab("new")');const all=browser.browsers.get(tab.id).pages.map(p=>p.view.webContents);assert.equal(all.length,2);
 await evaluate(shell,'window.hermesDesktop.browserAction("close")');await until(()=>all.every(w=>w.isDestroyed())&&!browser.browsers.has(tab.id),'close releases every tab');
 server.close();console.log('BROWSER_TABS_OK');app.exit(0);
})().catch(error=>{console.error(error.stack);server.close();app.exit(1)});
`);
    const output = execFileSync('xvfb-run', ['-a', require('electron'), '--no-sandbox', join(folder, 'harness.cjs')], { encoding: 'utf8', timeout: 140000, env: process.env, maxBuffer: 2_000_000 });
    assert.match(output, /BROWSER_TABS_OK/); console.log(output.trim());
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('Electron: Hermes works on the front tab, keeps its tab while it works and follows a tab its click opens', { skip: !process.env.HERMES_TEST_ELECTRON, timeout: 120000 }, async () => {
  const root = new URL('..', import.meta.url).pathname, folder = await mkdtemp(join(tmpdir(), 'hermes-browser-tabs-agent-'));
  try {
    const bundle = await build({ entryPoints: [join(root, 'src/main/browser-sidebar.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false });
    await writeFile(join(folder, 'sidebar.cjs'), bundle.outputFiles[0].text);
    await cp(join(root, 'dist/preload/browser-page.cjs'), join(folder, 'browser-page.cjs'));
    await writeFile(join(folder, 'harness.cjs'), String.raw`
const {app,BrowserWindow}=require('electron');const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path');
app.setPath('userData',path.join(__dirname,'user-data'));app.commandLine.appendSwitch('disable-gpu');
const {DesktopBrowserSidebar,browserPartition}=require('./sidebar.cjs');
${fixturePage}
const server=http.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end(page(req.url));});
const until=async(check,label,ms=12000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out: '+label);};
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
  await app.whenReady();
  const window=new BrowserWindow({width:1200,height:800,show:true});await window.loadURL('about:blank');
  const sidebar=new DesktopBrowserSidebar(window,()=>{},undefined,{preload:path.join(__dirname,'browser-page.cjs'),partitionFor:()=>browserPartition('server','p1')});
  sidebar.setBounds({x:600,y:0,width:600,height:800,visible:true});sidebar.layout('a',true);
  const run=(action,args={},signal=new AbortController().signal)=>sidebar.command('a',action,args,signal,30000);
  await sidebar.open('a',base+'/user');const group=sidebar.browsers.get('a'),userTab=group.active;
  await until(()=>userTab.view.webContents.getURL()===base+'/user'&&!userTab.view.webContents.isLoading(),'user page');
  sidebar.tab('a','new');const agentTab=group.active;
  // Hermes acts on the front tab.
  await run('navigate',{url:base+'/agent'});assert.equal(agentTab.view.webContents.getURL(),base+'/agent');assert.equal(userTab.view.webContents.getURL(),base+'/user');
  assert.equal(sidebar.state('a').tabs.find(t=>t.id===agentTab.id).control,'agent','the strip marks the tab Hermes uses');
  // The user shows another tab while Hermes holds control: Hermes stays on its tab, in the background.
  sidebar.tab('a','select',userTab.id);assert.equal(group.active,userTab);
  let snap=await run('snapshot');assert.match(snap.text,/Page \/agent/);
  assert.equal(userTab.view.getVisible(),true);assert.equal(agentTab.view.getVisible(),false);assert.ok(agentTab.view.getBounds().width>=600,'background tab keeps a real size');
  // A click that opens a new tab: Hermes continues there; the user's front tab stays in front.
  const ref=/\[(e\d+)\] link "Open child"/.exec(snap.text)[1];
  const clicked=await run('click',{ref});assert.equal(clicked.new_tab,true);assert.equal(clicked.url,base+'/childagent');assert.equal(clicked.tabs,3);
  const childTab=group.pages[group.pages.indexOf(agentTab)+1];assert.equal(childTab.view.webContents.getURL(),base+'/childagent','new tab after its opener');
  assert.equal(group.active,userTab,'a background tab does not take the front');
  snap=await run('snapshot');assert.match(snap.text,/Page \/childagent/,'next action lands on the new tab, with its layout');
  // Handoff shows the tab where Hermes waits.
  const handoff=run('handoff',{message:'Please sign in here.'});
  await until(()=>group.active===childTab&&sidebar.state('a').control==='waiting','handoff brings its tab to the front');
  sidebar.control('a','done');assert.equal((await handoff).done,true);
  // A user takeover on Hermes's tab pauses Hermes there.
  sidebar.tab('a','select',childTab.id);await run('snapshot');
  childTab.view.webContents.sendInputEvent({type:'keyDown',keyCode:'A'});await until(()=>childTab.control==='user','takeover');
  assert.equal(sidebar.state('a').tabs.find(t=>t.id===childTab.id).control,'user');
  sidebar.control('a','resume');assert.equal(childTab.control,undefined);
  // Closing Hermes's tab: the next action uses the front tab.
  sidebar.tab('a','close',childTab.id);snap=await run('snapshot');assert.equal(group.agent,group.active);
  sidebar.dispose();server.close();console.log('BROWSER_TABS_AGENT_OK');app.exit(0);
})().catch(error=>{console.error(error.stack);server.close();app.exit(1)});
`);
    const output = execFileSync('xvfb-run', ['-a', require('electron'), '--no-sandbox', join(folder, 'harness.cjs')], { encoding: 'utf8', timeout: 110000, env: process.env, maxBuffer: 2_000_000 });
    assert.match(output, /BROWSER_TABS_AGENT_OK/); console.log(output.trim());
  } finally { await rm(folder, { recursive: true, force: true }); }
});
