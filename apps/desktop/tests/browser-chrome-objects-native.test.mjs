// Chrome's page objects in the built-in browser (docs/desktop-browser-control.md §8): Google sign-in
// rejects a browser without chrome.app, chrome.csi and chrome.loadTimes. Production executor and preloads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);

test('Electron: tabs, new tabs and sign-in popups have Chrome page objects before page scripts run', { skip: !process.env.HERMES_TEST_ELECTRON, timeout: 90000 }, async () => {
  const root = new URL('..', import.meta.url).pathname, folder = await mkdtemp(join(tmpdir(), 'hermes-browser-chrome-'));
  try {
    const bundle = await build({ entryPoints: [join(root, 'src/main/browser-sidebar.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false });
    await writeFile(join(folder, 'sidebar.cjs'), bundle.outputFiles[0].text);
    for (const name of ['browser-page.cjs', 'browser-popup.cjs']) await cp(join(root, 'dist/preload', name), join(folder, name));
    await writeFile(join(folder, 'harness.cjs'), String.raw`
const {app,BrowserWindow}=require('electron');const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path');
app.setPath('userData',path.join(__dirname,'user-data'));app.commandLine.appendSwitch('disable-gpu');
const {DesktopBrowserSidebar,browserPartition}=require('./sidebar.cjs');
// The first inline script records what the page saw before any of its own code ran.
const page=url=>'<!doctype html><title>'+url+'</title><script>window.seen=[typeof chrome,typeof chrome.app,typeof chrome.csi,typeof chrome.loadTimes,chrome.app&&chrome.app.isInstalled].join(",")</script><h1>'+url+'</h1>';
const server=http.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end(page(req.url));});
const until=async(check,label)=>{const end=Date.now()+12000;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out: '+label);};
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
  await app.whenReady();const window=new BrowserWindow({width:1200,height:800,show:true});await window.loadURL('about:blank');
  const sidebar=new DesktopBrowserSidebar(window,()=>{},undefined,{preload:path.join(__dirname,'browser-page.cjs'),popupPreload:path.join(__dirname,'browser-popup.cjs'),partitionFor:()=>browserPartition('server','p')});
  sidebar.setBounds({x:600,y:0,width:600,height:800,visible:true});sidebar.layout('a',true);
  const expected='object,object,function,function,false';
  await sidebar.open('a',base+'/tab');const group=sidebar.browsers.get('a'),web=group.active.view.webContents;
  await until(()=>!web.isLoading()&&web.getURL()===base+'/tab','tab page');
  assert.equal(await web.executeJavaScript('seen'),expected,'tab page');
  const shape=await web.executeJavaScript('JSON.stringify({csi:Object.keys(chrome.csi()).sort(),load:Object.keys(chrome.loadTimes()).length,state:chrome.app.InstallState.NOT_INSTALLED,running:chrome.app.runningState()})');
  assert.deepEqual(JSON.parse(shape),{csi:['onloadT','pageT','startE','tran'],load:13,state:'not_installed',running:'cannot_run'});
  assert.equal(await web.executeJavaScript('typeof require+typeof process+typeof ipcRenderer+typeof window.hermes'),'undefinedundefinedundefinedundefined','nothing else reaches the page');
  // A new tab that the page opens.
  await web.executeJavaScript('window.open('+JSON.stringify(base+'/new-tab')+');void 0',true);
  await until(()=>group.pages.length===2&&group.active.view.webContents.getURL()===base+'/new-tab'&&!group.active.view.webContents.isLoading(),'new tab');
  assert.equal(await group.active.view.webContents.executeJavaScript('seen'),expected,'new tab');
  // A sign-in popup (window features): a real window with the popup preload.
  const before=new Set(BrowserWindow.getAllWindows());
  await web.executeJavaScript('window.open('+JSON.stringify(base+'/popup')+',"signin","width=400,height=500");void 0',true);
  await until(()=>BrowserWindow.getAllWindows().some(w=>!before.has(w)&&w.webContents.getURL()===base+'/popup'&&!w.webContents.isLoading()),'popup');
  const popup=BrowserWindow.getAllWindows().find(w=>!before.has(w));
  assert.equal(await popup.webContents.executeJavaScript('seen'),expected,'popup');
  assert.equal(await popup.webContents.executeJavaScript('typeof require+typeof process'),'undefinedundefined');
  sidebar.dispose();server.close();console.log('CHROME_OBJECTS_OK');app.exit(0);
})().catch(error=>{console.error(error.stack);server.close();app.exit(1)});
`);
    const output = execFileSync('xvfb-run', ['-a', require('electron'), '--no-sandbox', join(folder, 'harness.cjs')], { encoding: 'utf8', timeout: 80000, env: process.env, maxBuffer: 2_000_000 });
    assert.match(output, /CHROME_OBJECTS_OK/); console.log(output.trim());
  } finally { await rm(folder, { recursive: true, force: true }); }
});
