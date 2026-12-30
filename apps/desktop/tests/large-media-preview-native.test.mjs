// Electron: a video above the 10 MiB in-memory limit streams from a cache file into the preview.
// Test transport is a fixture (it streams the bytes to disk like the real transport); everything else is production code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require=createRequire(import.meta.url);
test('Electron: a large video previews while it downloads, seeks, shows in the gallery and leaves no cache file', {skip:!process.env.HERMES_TEST_ELECTRON,timeout:120000},async()=>{
  const root=new URL('..',import.meta.url).pathname,folder=await mkdtemp(join(tmpdir(),'hermes-large-media-'));
  try {
    await cp(join(root,'dist'),join(folder,'dist'),{recursive:true});
    const bundle=await build({entryPoints:[join(root,'src/main/index.ts')],bundle:true,platform:'node',format:'cjs',external:['electron'],write:false,plugins:[{name:'test-exports',setup(b){b.onLoad({filter:/src\/main\/index\.ts$/},async args=>({contents:await readFile(args.path,'utf8')+'\nexport {service}; export const sidebarForTest=()=>browser; export const tabsForTest=()=>tabs;\n',loader:'ts'}));}}]});
    await writeFile(join(folder,'dist/main/index.cjs'),bundle.outputFiles[0].text);
    await writeFile(join(folder,'harness.cjs'),String.raw`
const {app,BrowserWindow}=require('electron');
const appWindows=()=>BrowserWindow.getAllWindows().filter(w=>w.isFocusable());const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
app.setPath('userData',path.join(__dirname,'user-data'));app.setPath('temp',path.join(__dirname,'temp'));app.commandLine.appendSwitch('disable-gpu');
const {service:accounts,sidebarForTest,tabsForTest}=require('./dist/main/index.cjs');
const service=accounts.primary;
const a='th_aaaaaaaa',pages=new Map(),memory=[],streamed=[];
// A real MP4 (moov first) with a 12 MiB free box after its media: 12 MiB + 7 KiB, playable.
const small=fs.readFileSync(${JSON.stringify(new URL('./fixtures/preview-video.mp4', import.meta.url).pathname)});
const pad=Buffer.alloc(12*1024*1024);pad.writeUInt32BE(pad.length,0);pad.write('free',4);
const big=Buffer.concat([small,pad]);
const fixtures=[['big','holiday.mp4','video/mp4',big],['clip','clip.mp4','video/mp4',small],['note','notes.txt','text/plain',Buffer.from('notes')],['huge','scan.pdf','application/pdf',Buffer.alloc(11*1024*1024)]];
const data=new Map(fixtures.map(([id,name,mime,bytes])=>[id,{bytes,attachment:{id,thread_id:a,name,mime,size:bytes.length,state:'available'}}]));
// The transport streams 1 MiB at a time; the last MiB waits until the test releases it.
let release;const held=new Promise(r=>{release=r;});
const client={channels:new Map([['p',{id:'p',name:'Fixture project'}]]),threads:new Map([[a,{id:a,project_id:'p',title:'Large media',last_message_at:1}]]),messages:new Map(),receipts:new Map(),interactions:new Map(),attachments:new Map([...data].map(([id,f])=>[id,f.attachment])),isCatalogueReady:true,supportsLatest:true,
 isThreadAvailable:id=>client.threads.has(id),page:id=>pages.get(id),releasePage(id){pages.delete(id);client.messages.delete(id);},acquirePage(id){if(!pages.has(id))pages.set(id,{messages:client.messages,async openConversation(){client.messages.set(id,[
  {id:'m1',ref_seq:1,role:'user',text:'Files',attachments:['big','clip','note','huge'].map(id=>data.get(id).attachment)}]);service.changed();}});return pages.get(id);},
 async getAttachment(thread,id){const item=data.get(id)?.attachment;return item?.thread_id===thread?item:undefined;},
 async download(thread,id){memory.push(id);return new Uint8Array(data.get(id).bytes);},
 async downloadFile(thread,id,destination,signal,progress){streamed.push(id);const bytes=data.get(id).bytes,out=fs.openSync(destination,'wx',0o600);let at=0;
  try{while(at<bytes.length){if(signal?.aborted)throw Error('aborted');if(bytes.length-at<=1024*1024)await held;const n=Math.min(1024*1024,bytes.length-at);fs.writeSync(out,bytes,at,n,at);at+=n;progress?.(at,bytes.length);await new Promise(r=>setTimeout(r,10));}}
  catch(error){fs.closeSync(out);fs.rmSync(destination,{force:true});throw error;}fs.closeSync(out);return at;},close(){},};
service.initialize=async()=>{service.phase='connected';service.connectionState='online';service.connection={id:'a'.repeat(24),baseUrl:'https://controlled.example.test',token:'test-only-never-browser'};service.client=client;service.changed();};
const evaluate=(contents,code)=>contents.executeJavaScript(code,true).catch(error=>{throw Error('Renderer script failed: '+code.slice(0,200)+' '+error.message)});
async function until(check,label){console.log('CHECK '+label);const end=Date.now()+15000;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out: '+label);}
const cache=path.join(__dirname,'temp','Hermes','preview-media'),cached=()=>fs.existsSync(cache)?fs.readdirSync(cache).filter(n=>n.endsWith('.media')):[];
(async()=>{
 // A cache file of an earlier run is removed at start.
 fs.mkdirSync(cache,{recursive:true});fs.writeFileSync(path.join(cache,'left-over.media'),'x');
 await app.whenReady();await until(()=>appWindows().length,'window');const window=appWindows()[0],shell=window.webContents;
 await until(()=>!cached().includes('left-over.media'),'old cache file removed');
 await until(()=>evaluate(shell,'!!document.querySelector(".native-workspace")'),'workspace');
 await evaluate(shell,'window.hermesDesktop.selectThread('+JSON.stringify(a)+')');const manager=tabsForTest(),tab=[...manager.tabs.values()][0],chat=tab.view.webContents,browser=sidebarForTest();
 await until(()=>evaluate(chat,'document.querySelectorAll(".attachment-row").length===4'),'attachment cards');
 // Single-file preview of the 12 MiB video (no sequence).
 await evaluate(chat,'window.hermesDesktop.previewAttachment("big")');
 await until(()=>browser.browsers.has(tab.id),'pane created');const web=browser.browsers.get(tab.id).view.webContents;
 const video='document.querySelector("video")';
 await until(()=>evaluate(web,'(v=>!!v&&v.readyState>=1&&v.videoWidth===32)('+video+')'),'metadata loads before the download ends');
 assert.deepEqual(memory,[],'not held in memory');assert.deepEqual(streamed,['big']);assert.equal(cached().length,1,'one cache file while previewing');
 release();
 await evaluate(web,'(v=>{v.muted=true;return v.play()})('+video+')');await until(()=>evaluate(web,'!'+video+'.paused&&'+video+'.currentTime>0'),'video plays');
 await evaluate(web,'(v=>{v.pause();v.currentTime=v.duration/2})('+video+')');await until(()=>evaluate(web,'(v=>!v.seeking&&Math.abs(v.currentTime-v.duration/2)<0.2)('+video+')'),'seek with Range');
 // Gallery: the large video is a slide; the 11 MiB PDF is still left out.
 const cacheBefore=cached();
 await evaluate(chat,'(()=>{const row=[...document.querySelectorAll(".attachment-row")].find(e=>e.textContent.includes("holiday.mp4"));[...row.querySelectorAll("button")].find(e=>e.textContent==="Preview").click()})()');
 await until(()=>evaluate(web,'!!document.getElementById("track")&&document.getElementById("counter").textContent==="1 / 3"'),'gallery of 3 slides at the large video');
 assert.equal(cacheBefore.some(name=>cached().includes(name)),false,'the single preview file was deleted when the gallery replaced it');
 await until(()=>evaluate(web,'(v=>!!v&&v.readyState>=1&&v.videoWidth===32)(document.querySelectorAll(".slide")[0].querySelector("video"))'),'large video slide plays');
 assert.equal(await evaluate(web,'[...document.querySelectorAll(".slide")].map(s=>s.dataset.title).join(",")'),'holiday.mp4,clip.mp4,notes.txt');
 assert.equal(memory.includes('big'),false,'the slide streams too');
 // Closing the browser stops the preview and deletes the cache file.
 await evaluate(shell,'window.hermesDesktop.browserAction("close")');
 await until(()=>cached().length===0,'cache file deleted on close');
 console.log('LARGE_MEDIA_OK '+JSON.stringify({memory,streamed}));app.exit(0);
})().catch(error=>{console.error(error.stack);app.exit(1)});
`);
    const output=execFileSync('xvfb-run',['-a',require('electron'),'--no-sandbox',join(folder,'harness.cjs')],{encoding:'utf8',timeout:110000,env:process.env,maxBuffer:2_000_000});
    assert.match(output,/LARGE_MEDIA_OK/);console.log(output.trim());
  } finally {await rm(folder,{recursive:true,force:true});}
});
