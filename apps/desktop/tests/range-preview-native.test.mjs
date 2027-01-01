// Electron: with server byte ranges (plugin `attachment_ranges`) the preview passes Chromium's Range requests to the
// server and streams the replies: video, PDF and text above the old limits, Markdown with the reply renderer, and
// Chromium's own pinch zoom. The test client is a fixture that answers ranges from memory; everything else is production code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require=createRequire(import.meta.url);
test('Electron: previews stream from the server with Range, any size, and pinch zoom works', {skip:!process.env.HERMES_TEST_ELECTRON,timeout:150000},async()=>{
  const root=new URL('..',import.meta.url).pathname,folder=await mkdtemp(join(tmpdir(),'hermes-range-preview-'));
  try {
    await cp(join(root,'dist'),join(folder,'dist'),{recursive:true});
    const bundle=await build({entryPoints:[join(root,'src/main/index.ts')],bundle:true,platform:'node',format:'cjs',external:['electron'],write:false,plugins:[{name:'test-exports',setup(b){b.onLoad({filter:/src\/main\/index\.ts$/},async args=>({contents:await readFile(args.path,'utf8')+'\nexport {service}; export const sidebarForTest=()=>browser; export const tabsForTest=()=>tabs;\n',loader:'ts'}));}}]});
    await writeFile(join(folder,'dist/main/index.cjs'),bundle.outputFiles[0].text);
    await writeFile(join(folder,'harness.cjs'),String.raw`
const {app,BrowserWindow,nativeImage}=require('electron');
const appWindows=()=>BrowserWindow.getAllWindows().filter(w=>w.isFocusable());const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
app.setPath('userData',path.join(__dirname,'user-data'));app.setPath('temp',path.join(__dirname,'temp'));app.commandLine.appendSwitch('disable-gpu');
const {service:accounts,sidebarForTest,tabsForTest}=require('./dist/main/index.cjs');
const service=accounts.primary;
const a='th_aaaaaaaa',pages=new Map(),whole=[],ranges=[],thumbs=[];let open=0;
const MiB=1024*1024;
// A real MP4 (moov first) with a 12 MiB free box after its media.
const small=fs.readFileSync(${JSON.stringify(new URL('./fixtures/preview-video.mp4', import.meta.url).pathname)});
const pad=Buffer.alloc(12*MiB);pad.writeUInt32BE(pad.length,0);pad.write('free',4);
const big=Buffer.concat([small,pad]);
// An 11 MiB PDF: the padding is a comment line after the header, so offsets stay valid.
function pdf(){const stream='BT /F1 18 Tf 20 100 Td (Range PDF fixture) Tj ET';const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];let data='%PDF-1.4\n%'+'x'.repeat(11*MiB)+'\n',offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(data));data+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n';}const start=Buffer.byteLength(data);data+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF';return Buffer.from(data);}
const log=Buffer.from(Array.from({length:500000},(_,i)=>'line '+i+' of a long log').join('\n'));
const png=nativeImage.createFromBitmap(Buffer.alloc(400*300*4,200),{width:400,height:300}).toPNG();
const fixtures=[['big','holiday.mp4','video/mp4',big],['scan','scan.pdf','application/pdf',pdf()],['log','server.log','text/plain',log],['md','notes.md','text/markdown',Buffer.from('# Range title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n![photo](photo.png)\n')],['photo','photo.png','image/png',png],['tall','tall.jpg','image/jpeg',Buffer.from('not decoded here')]];
// Server thumbnails (plugin attachment_thumbnails): landscape 1536x1024 and portrait 683x1024 WebP.
const thumbnailFiles={photo:fs.readFileSync(${JSON.stringify(new URL('./fixtures/thumbnail-1536.webp', import.meta.url).pathname)}),tall:fs.readFileSync(${JSON.stringify(new URL('./fixtures/thumbnail-portrait.webp', import.meta.url).pathname)})};
const data=new Map(fixtures.map(([id,name,mime,bytes])=>[id,{bytes,attachment:{id,thread_id:a,name,mime,size:bytes.length,state:'available'}}]));
// The last MiB of the video waits until the test releases it: metadata and playback need no whole file.
let release;const held=new Promise(r=>{release=r;});
function answer(id,range,signal){
  const bytes=data.get(id).bytes;ranges.push([id,range]);
  const m=/^bytes=(\d*)-(\d*)$/.exec(range??'');let start=0,end=bytes.length-1,status=200;
  if(m){if(m[1]){start=+m[1];if(m[2])end=Math.min(end,+m[2]);}else start=bytes.length-(+m[2]);if(start>=bytes.length)return {status:416,contentRange:'bytes */'+bytes.length,body:null};status=206;}
  let at=start;open++;let closed=false;const done=()=>{if(!closed){closed=true;open--;}};signal.addEventListener('abort',done,{once:true});
  const body=new ReadableStream({async pull(c){if(signal.aborted){done();c.error(Error('aborted'));return;}if(at>end){done();c.close();return;}
    if(id==='big'&&bytes.length-at<=MiB)await held;const n=Math.min(256*1024,end+1-at);c.enqueue(new Uint8Array(bytes.subarray(at,at+n)));at+=n;},cancel(){done();}});
  return {status,contentLength:String(end-start+1),...(status===206?{contentRange:'bytes '+start+'-'+end+'/'+bytes.length}:{}),body};
}
const client={channels:new Map([['p',{id:'p',name:'Fixture project'}]]),threads:new Map([[a,{id:a,project_id:'p',title:'Range preview',last_message_at:1}]]),messages:new Map(),receipts:new Map(),interactions:new Map(),attachments:new Map([...data].map(([id,f])=>[id,f.attachment])),isCatalogueReady:true,supportsLatest:true,supportsAttachmentRanges:true,supportsAttachmentThumbnails:true,
 isThreadAvailable:id=>client.threads.has(id),page:id=>pages.get(id),releasePage(id){pages.delete(id);client.messages.delete(id);},acquirePage(id){if(!pages.has(id))pages.set(id,{messages:client.messages,async openConversation(){client.messages.set(id,[
  {id:'m1',ref_seq:1,role:'user',text:'Files',attachments:['big','scan','log','md','photo','tall'].map(id=>data.get(id).attachment)}]);service.changed();}});return pages.get(id);},
 async getAttachment(thread,id){const item=data.get(id)?.attachment;return item?.thread_id===thread?item:undefined;},
 async download(thread,id){whole.push(id);return new Uint8Array(data.get(id).bytes);},
 async downloadFile(thread,id){whole.push(id);throw Error('not used');},
 async thumbnail(thread,id,signal,edge){thumbs.push([id,edge]);return new Uint8Array(thumbnailFiles[id]);},
 async attachmentRange(thread,id,range,signal){if(thread!==a)throw Error('wrong thread');return answer(id,range,signal);},close(){},};
service.initialize=async()=>{service.phase='connected';service.connectionState='online';service.connection={id:'a'.repeat(24),baseUrl:'https://controlled.example.test',token:'test-only-never-browser'};service.client=client;service.changed();};
const evaluate=(contents,code)=>contents.executeJavaScript(code,true).catch(error=>{throw Error('Renderer script failed: '+code.slice(0,200)+' '+error.message)});
async function until(check,label){console.log('CHECK '+label);const end=Date.now()+20000;while(Date.now()<end){if(await check())return;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out: '+label);}
const cache=path.join(__dirname,'temp','Hermes','preview-media'),cached=()=>fs.existsSync(cache)?fs.readdirSync(cache).filter(n=>n.endsWith('.media')):[];
const preview=(chat,name)=>evaluate(chat,'(()=>{const row=[...document.querySelectorAll(".attachment-row")].find(e=>e.textContent.includes('+JSON.stringify(name)+'));[...row.querySelectorAll("button")].find(e=>e.textContent==="Preview").click()})()');
(async()=>{
 await app.whenReady();await until(()=>appWindows().length,'window');const window=appWindows()[0],shell=window.webContents;
 await until(()=>evaluate(shell,'!!document.querySelector(".native-workspace")'),'workspace');
 await evaluate(shell,'window.hermesDesktop.selectThread('+JSON.stringify(a)+')');const manager=tabsForTest(),tab=[...manager.tabs.values()][0],chat=tab.view.webContents,browser=sidebarForTest();
 await until(()=>evaluate(chat,'document.querySelectorAll(".attachment-row").length===6'),'attachment cards');
 // Message images come from the server thumbnail: own aspect ratio, at most the column width and 480 px high.
 const box=name=>evaluate(chat,'(n=>{const i=[...document.querySelectorAll(".attachment-image img")].find(e=>e.alt===n);if(!i||!i.complete||!i.naturalWidth)return null;const r=i.getBoundingClientRect(),c=i.closest(".attachment-card").getBoundingClientRect();return {w:r.width,h:r.height,nw:i.naturalWidth,nh:i.naturalHeight,column:c.width,src:i.src.slice(0,22)}})('+JSON.stringify(name)+')');
 await until(async()=>!!(await box('photo.png'))&&!!(await box('tall.jpg')),'message images');
 const wide=await box('photo.png'),tall=await box('tall.jpg');console.log('IMAGES '+JSON.stringify({wide,tall}));
 assert.equal(wide.src,'data:image/webp;base64');assert.equal(wide.nw,1536);
 assert.ok(wide.w<=wide.column+0.5&&wide.h<=480.5&&Math.abs(wide.w/wide.h-1.5)<0.02&&wide.w>260,'landscape fills the column: '+JSON.stringify(wide));
 assert.ok(Math.abs(tall.h-480)<0.6&&Math.abs(tall.w/tall.h-683/1024)<0.02,'portrait is 480 px high: '+JSON.stringify(tall));
 assert.deepEqual(thumbs.sort(),[['photo',undefined],['tall',undefined]],'one 1536 px thumbnail each (the default size)');
 // Single-file preview of the video: Chromium's requests carry Range and stream through.
 await evaluate(chat,'window.hermesDesktop.previewAttachment("big")');
 await until(()=>browser.browsers.has(tab.id),'pane created');const web=browser.browsers.get(tab.id).view.webContents;
 const video='document.querySelector("video")';
 await until(()=>evaluate(web,'(v=>!!v&&v.readyState>=1&&v.videoWidth===32)('+video+')'),'metadata loads before the file is complete');
 assert.ok(ranges.some(([id,range])=>id==='big'&&/^bytes=0-/.test(range??'')),'Range passed through: '+JSON.stringify(ranges));
 // Chromium hands a media URL to its own player and drops the first navigation stream: loadURL rejects although
 // the page committed and plays. The toolbar must not show a load error over the playing video.
 await new Promise(r=>setTimeout(r,500));
 assert.equal(browser.state(tab.id)?.error,undefined,'no load error over a working video: '+browser.state(tab.id)?.error);
 release();
 await evaluate(web,'(v=>{v.muted=true;return v.play()})('+video+')');await until(()=>evaluate(web,'!'+video+'.paused&&'+video+'.currentTime>0'),'video plays');
 await evaluate(web,'(v=>{v.pause();v.currentTime=v.duration/2})('+video+')');await until(()=>evaluate(web,'(v=>!v.seeking&&Math.abs(v.currentTime-v.duration/2)<0.2)('+video+')'),'seek');
 // Out of view (another Session in front): the video pauses and the page is muted; back in view it is unmuted and stays paused.
 const playing=()=>evaluate(web,'!'+video+'.paused');
 await evaluate(web,'(v=>{v.muted=false;v.loop=true;return v.play()})('+video+')',true);await until(playing,'plays again');
 browser.layout(tab.id,false);
 await until(async()=>!(await playing())&&web.isAudioMuted(),'out of view: paused and muted');
 browser.layout(tab.id,true);await until(()=>!web.isAudioMuted(),'back in view: unmuted');
 assert.equal(await playing(),false,'stays paused until the user plays it');
 // Picture in Picture: out of view the video keeps playing with sound.
 await evaluate(web,'(v=>v.play().then(()=>v.requestPictureInPicture()).then(()=>true))('+video+')',true);
 await until(()=>evaluate(web,'document.pictureInPictureElement===document.querySelector("video")'),'picture in picture');
 browser.layout(tab.id,false);await new Promise(r=>setTimeout(r,800));
 assert.equal(await playing(),true,'PiP keeps playing');assert.equal(web.isAudioMuted(),false,'PiP keeps its sound');
 await evaluate(web,'document.exitPictureInPicture()',true);browser.layout(tab.id,true);
 await evaluate(web,'(v=>v.pause())('+video+')');
 // Gallery: every file is a slide, including the 11 MiB PDF and the 13 MB log (both above the old 10 MiB limit).
 await preview(chat,'holiday.mp4');
 await until(()=>evaluate(web,'!!document.getElementById("track")&&document.getElementById("counter").textContent==="1 / 6"'),'gallery of 6 slides');
 const frameFor=name=>web.mainFrame.framesInSubtree.find(f=>decodeURIComponent(f.url).endsWith('/'+name));
 const at=async(index,name)=>until(()=>evaluate(web,'document.getElementById("counter").textContent==="'+(index+1)+' / 6"&&document.title==='+JSON.stringify(name)),'slide '+name);
 await evaluate(web,'document.getElementById("next").click()');await at(1,'scan.pdf');
 const pdfPage=async()=>{const bitmap=(await web.capturePage()).toBitmap();let white=0;for(let i=0;i<bitmap.length;i+=4)if(bitmap[i]>245&&bitmap[i+1]>245&&bitmap[i+2]>245)white++;return white>2000;};
 await until(()=>web.mainFrame.framesInSubtree.some(f=>f.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/')),'PDF viewer frame');
 await until(pdfPage,'11 MiB PDF rendered');
 await evaluate(web,'document.getElementById("next").click()');await at(2,'server.log');
 await until(async()=>{const f=frameFor('server.log');return !!f&&await f.executeJavaScript('document.contentType==="text/plain"&&document.body.textContent.startsWith("line 0 of a long log")').catch(()=>false);},'log in Chromium text view');
 await evaluate(web,'document.getElementById("next").click()');await at(3,'notes.md');
 await until(async()=>{const f=frameFor('notes.md');return !!f&&await f.executeJavaScript('document.querySelector(".message-markdown h1")?.textContent==="Range title"&&!!document.querySelector("table")&&(i=>!!i&&i.complete&&i.naturalWidth===400)(document.querySelector("img[alt=photo]"))').catch(()=>false);},'Markdown with the reply renderer and its sibling image');
 // Message images use server thumbnails and every preview streams: no file is read whole.
 assert.deepEqual(whole,[],'nothing read whole: '+JSON.stringify(whole));
 assert.deepEqual(cached(),[],'no cache file');
 // Pinch zoom: Chromium's own, on an image slide of the gallery and on the single image preview.
 const pinch=async(label)=>{web.debugger.attach('1.3');try{await web.debugger.sendCommand('Input.synthesizePinchGesture',{x:100,y:100,scaleFactor:2.5,gestureSourceType:'mouse'});}finally{web.debugger.detach();}
   await until(()=>evaluate(web,'window.visualViewport.scale>2'),label);};
 await evaluate(web,'document.getElementById("next").click()');await at(4,'photo.png');
 await until(()=>evaluate(web,'(i=>!!i&&i.complete&&i.naturalWidth===400)(document.querySelectorAll(".slide")[4].querySelector("img"))'),'image slide');
 await pinch('pinch zoom on the gallery image');
 await evaluate(chat,'window.hermesDesktop.previewAttachment("photo")');
 await until(()=>evaluate(web,'document.contentType==="image/png"&&document.images[0]?.complete&&document.images[0].naturalWidth===400'),'image preview');
 await until(()=>evaluate(web,'window.visualViewport.scale===1'),'a new page opens unzoomed');
 await pinch('pinch zoom on the single image');
 // Closing the browser ends every open stream.
 await evaluate(shell,'window.hermesDesktop.browserAction("close")');
 await until(()=>open===0,'all range streams end on close');
 // A real failure still shows the error: a refused connection in a new tab.
 await browser.open(tab.id,'http://127.0.0.1:9/',{newTab:true});
 await until(()=>browser.state(tab.id)?.error==="The page could not be loaded. Check the address or reload.",'refused connection shows the error');
 console.log('RANGE_PREVIEW_OK '+JSON.stringify({requests:ranges.length}));app.exit(0);
})().catch(error=>{console.error(error.stack);app.exit(1)});
`);
    const output=execFileSync('xvfb-run',['-a',require('electron'),'--no-sandbox',join(folder,'harness.cjs')],{encoding:'utf8',timeout:140000,env:process.env,maxBuffer:4_000_000});
    assert.match(output,/RANGE_PREVIEW_OK/);console.log(output.trim());
  } finally {await rm(folder,{recursive:true,force:true});}
});
