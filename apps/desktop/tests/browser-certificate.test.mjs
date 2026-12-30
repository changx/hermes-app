// Built-in browser and untrusted (self-signed) certificates: the user decides; real Electron with a real HTTPS server on a bare IP address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { cp, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);

test('Electron: built-in browser opens a self-signed HTTPS site only after the user agrees', { skip: !process.env.HERMES_TEST_ELECTRON, timeout: 120000 }, async () => {
  const root = new URL('..', import.meta.url).pathname, folder = await mkdtemp(join(tmpdir(), 'hermes-certificate-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(folder, 'key.pem'), '-out', join(folder, 'cert.pem'), '-days', '2', '-subj', '/CN=Router', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    await cp(join(root, 'dist'), join(folder, 'dist'), { recursive: true });
    const bundle = await build({ entryPoints: [join(root, 'src/main/index.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], write: false,
      plugins: [{ name: 'test-exports', setup(b) { b.onLoad({ filter: /src\/main\/index\.ts$/ }, async args => ({ contents: await readFile(args.path, 'utf8') + '\nexport {service}; export const sidebarForTest=()=>browser; export const tabsForTest=()=>tabs;\n', loader: 'ts' })); } }] });
    await writeFile(join(folder, 'dist/main/index.cjs'), bundle.outputFiles[0].text);
    await writeFile(join(folder, 'harness.cjs'), String.raw`
const {app,BrowserWindow}=require('electron');const assert=require('node:assert/strict'),https=require('node:https'),fs=require('node:fs'),path=require('node:path');
app.setPath('userData',path.join(__dirname,'user-data'));app.commandLine.appendSwitch('disable-gpu');
const {service:accounts,sidebarForTest,tabsForTest}=require('./dist/main/index.cjs');const service=accounts.primary;
const seen=[];let base,port;
const server=https.createServer({key:fs.readFileSync(path.join(__dirname,'key.pem')),cert:fs.readFileSync(path.join(__dirname,'cert.pem'))},(req,res)=>{seen.push(req.headers.host+req.url);
 if(req.url==='/pixel.png'){res.writeHead(200,{'Content-Type':'image/png'});res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64'));return;}
 res.writeHead(200,{'Content-Type':'text/html'});res.end('<title>Router</title><h1 id="inside">Router '+req.url+'</h1><img id="same" src="/pixel.png"><img id="other" src="https://localhost:'+port+'/pixel.png">');});
const a='th_aaaaaaaa',pages=new Map();
const client={channels:new Map([['p',{id:'p',name:'Fixture project'}]]),threads:new Map([[a,{id:a,project_id:'p',title:'Router session',last_message_at:1}]]),messages:new Map(),receipts:new Map(),interactions:new Map(),attachments:new Map(),isCatalogueReady:true,supportsLatest:true,
 isThreadAvailable:id=>client.threads.has(id),page:id=>pages.get(id),releasePage(id){pages.delete(id);client.messages.delete(id);},acquirePage(id){if(!pages.has(id))pages.set(id,{messages:client.messages,async openConversation(){client.messages.set(id,[]);service.changed();}});return pages.get(id);},close(){}};
service.initialize=async()=>{service.phase='connected';service.connectionState='online';service.connection={id:'a'.repeat(24),baseUrl:'https://controlled.example.test',token:'test-only'};service.client=client;service.selectedChannelId='p';service.localDraftStore={async list(){return{}},async put(){},async clear(){}};service.changed();};
const evaluate=(c,code)=>c.executeJavaScript(code,true);
async function until(check,label){console.log('CHECK '+label);const end=Date.now()+15000;while(Date.now()<end){try{if(await check())return;}catch{}await new Promise(r=>setTimeout(r,25));}throw Error('Timed out: '+label);}
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));port=server.address().port;base='https://127.0.0.1:'+port;
 await app.whenReady();await until(()=>BrowserWindow.getAllWindows().some(w=>w.isFocusable()),'window');const window=BrowserWindow.getAllWindows().find(w=>w.isFocusable()),shell=window.webContents;
 await until(()=>evaluate(shell,'!!document.querySelector(".native-workspace")'),'workspace');
 await evaluate(shell,'window.hermesDesktop.selectThread('+JSON.stringify(a)+')');const tab=[...tabsForTest().tabs.values()][0],browser=sidebarForTest();
 const asked=[];let reply=false,release;browser.options.askCertificate=(parent,host)=>{asked.push({host,parent:parent===window});return new Promise(r=>{release=()=>r(reply);});};
 // 1. Cancel: no request reaches the site, the page shows the certificate message, and the choice is not remembered.
 void browser.open(tab.id,base+'/one');await until(()=>asked.length===1,'asked once');
 assert.deepEqual(asked[0],{host:'127.0.0.1:'+port,parent:true});release();
 await until(()=>/certificate is not trusted/.test(browser.browsers.get(tab.id).state.error||''),'certificate message after cancel');assert.deepEqual(seen,[]);
 // 2. Open Anyway: the page opens; resources from the same host load, another host with an untrusted certificate is refused without asking.
 reply=true;void browser.open(tab.id,base+'/two');await until(()=>asked.length===2,'asked again after cancel');release();
 const web=browser.browsers.get(tab.id).view.webContents;
 await until(()=>evaluate(web,'document.querySelector("#inside")?.textContent==="Router /two"&&document.querySelector("#same").complete&&document.querySelector("#other").complete'),'page opened');
 assert.equal(await evaluate(web,'document.querySelector("#same").naturalWidth'),1);assert.equal(await evaluate(web,'document.querySelector("#other").naturalWidth'),0);
 assert.equal(browser.browsers.get(tab.id).state.error,undefined);
 // 3. The same host and certificate open again without asking until quit.
 await browser.open(tab.id,base+'/three');await until(()=>evaluate(web,'document.querySelector("#inside")?.textContent==="Router /three"'),'remembered');
 assert.equal(asked.length,2);assert.ok(!seen.some(u=>u.startsWith('localhost')),'the other host got no request');
 console.log('CERTIFICATE_OK '+JSON.stringify({asked:asked.length,seen}));server.close();app.exit(0);
})().catch(error=>{console.error(error.stack);server.close();app.exit(1)});
`);
    const output = execFileSync('xvfb-run', ['-a', require('electron'), '--no-sandbox', join(folder, 'harness.cjs')], { encoding: 'utf8', timeout: 110000, env: process.env, maxBuffer: 2_000_000 });
    assert.match(output, /CERTIFICATE_OK/); console.log(output.trim());
  } finally { await rm(folder, { recursive: true, force: true }); }
});
