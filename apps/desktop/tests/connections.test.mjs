import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
// HttpError comes from the same bundle, so `instanceof` in the service matches the test's errors.
const bundle = await build({ stdin:{contents:"export * from './src/main/connections'; export { HttpError } from '@hermes-app/client';",resolveDir:new URL('..',import.meta.url).pathname,loader:'ts'},bundle:true,platform:'node',format:'cjs',external:['electron'],write:false });
const mod={exports:{}};
new Function('require','module','exports',bundle.outputFiles[0].text)(name=>name==='electron'?{app:{getPath:()=>tmpdir()},safeStorage:{}}:require(name),mod,mod.exports);
const {DesktopConnections,HttpError}=mod.exports;
const request={baseUrl:'https://second.example.test',code:'ABCD-EFGH-JKLM-NPQR',deviceName:'Test desktop'};
function fixture() {
  const published=[],writes=[],records=new Map();
  const workspace=new DesktopConnections(s=>published.push(s));
  workspace.ready=true;
  workspace.index={async save(entries){writes.push(structuredClone(entries));},async load(){return [];}};
  const nameWrites=[];
  workspace.nameStore={saved:{},async save(names){nameWrites.push(structuredClone(names));this.saved=structuredClone(names);},async load(){return structuredClone(this.saved);}};
  const cleared=[];
  const drafts={async list(id){return records.get(id)??{};},async put(id,key,draft){records.set(id,{...(records.get(id)??{}),[key]:draft});},async clear(id){cleared.push(['drafts',id]);records.delete(id);},async flush(){}};
  const outbox={async list(){return [];},async clear(id){cleared.push(['outbox',id]);},async put(){},async remove(){}};
  workspace.drafts=drafts; workspace.outbox=outbox;
  function install(service,letter,server) {
    service.connection={id:letter.repeat(24),baseUrl:server,token:'fixture-only-private-token'};
    service.phase='connected';service.connectionState='online';service.selectedChannelId='p';
    service.localDraftStore=drafts;service.outboxStore=outbox;
    service.store={async delete(){cleared.push(['credential',letter]);}};
    const pages=new Map(),calls=[];
    const client={channels:new Map([['p',{id:'p',name:'Shared Project'}]]),threads:new Map([['th_same0000',{id:'th_same0000',project_id:'p',title:letter+' session',last_message_at:1}]]),messages:new Map(),receipts:new Map(),attachments:new Map(),interactions:new Map(),supportsSessionLabels:true,isCatalogueReady:true,
      isThreadAvailable:id=>client.threads.has(id),page:id=>pages.get(id),releasePage(id){pages.delete(id);},
      acquirePage(id){const page={messages:client.messages,currentOlderCursor:undefined,async openConversation(){client.messages.set(id,[{id:'same-message',role:'assistant',text:letter+' content',ref_seq:1}]);service.changed();}};pages.set(id,page);return page;},
      async getModelSettings(){calls.push(['model-read',letter]);return {model:letter,provider:'fixture',providers:[]};},
      async stop(id){calls.push(['stop',id]);},async markResultRead(id){calls.push(['read',id]);},close(){calls.push(['close']);},
    };service.client=client;return {service,client,calls};
  }
  const a=install(workspace.primary,'a','https://first.example.test');
  const account=workspace.make('b'.repeat(24),request.baseUrl),b=install(account.service,'b',request.baseUrl);
  workspace.entries=[{id:account.id,server:request.baseUrl}];
  return {workspace,a,b,published,writes,nameWrites,cleared,records,other:'b'.repeat(24)+':th_same0000'};
}
test('multi-connection projection isolates equal raw Project/Thread IDs, content, links and model targets',async()=>{
  const f=fixture(),s=f.workspace.snapshot();
  assert.equal(s.connections.length,2);assert.equal(new Set(s.channels.map(c=>c.id)).size,2);assert.equal(new Set(s.threads.map(t=>t.id)).size,2);
  await f.workspace.selectThread('th_same0000');await f.workspace.selectThread(f.other);
  assert.equal(f.workspace.snapshot('th_same0000').messages[0].text,'a content');
  assert.equal(f.workspace.snapshot(f.other).messages[0].text,'b content');
  assert.match(f.workspace.sessionLink(f.other),/second\.example\.test/);
  await f.workspace.getModelSettings('a'.repeat(24));await f.workspace.getModelSettings('b'.repeat(24));
  assert.deepEqual(f.a.calls,[['model-read','a']]);assert.deepEqual(f.b.calls,[['model-read','b']]);
  assert.equal(JSON.stringify(f.workspace.snapshot()).includes('fixture-only-private-token'),false);
});
test('a suggested reply names its side chat by the UI ID of its connection',()=>{
  const f=fixture(),external={source:'telegram',account:'nan',chat_id:'1',chat_kind:'dm',auto_reply:{state:'on',on_command:'/on',off_command:'/off',suggestion:{count:1,thread_id:'th_side0000'}}};
  for(const c of [f.a.client,f.b.client]){c.threads.get('th_same0000').external=external;c.threads.set('th_side0000',{id:'th_side0000',project_id:'p',title:'side',side_of:{thread_id:'th_same0000',anchor_ref_seq:1}});}
  f.a.service.listedThreads=new Map(f.a.client.threads);f.b.service.listedThreads=new Map(f.b.client.threads);
  const threads=f.workspace.snapshot().threads,main=id=>threads.find(t=>t.id===id);
  assert.equal(main('th_same0000').external.auto_reply.suggestion.thread_id,'th_side0000');
  assert.equal(main(f.other).external.auto_reply.suggestion.thread_id,'b'.repeat(24)+':th_side0000');
  for(const t of [main('th_same0000'),main(f.other)]) assert.equal(main(t.external.auto_reply.suggestion.thread_id)?.sideOf?.threadId,t.id);
  assert.equal(external.auto_reply.suggestion.thread_id,'th_side0000','the service row is not changed');
});
test('draft records qualify UI IDs, retain raw IDs on disk and reject another account identity',async()=>{
  const f=fixture(),draft={text:'peer draft',attachments:[]};
  await f.workspace.saveLocalDraft('b'.repeat(24),f.other,draft);
  assert.deepEqual(f.records.get('b'.repeat(24)),{th_same0000:draft});
  assert.deepEqual(await f.workspace.loadLocalDrafts('b'.repeat(24)),{[f.other]:draft});
  await assert.rejects(f.workspace.saveLocalDraft('a'.repeat(24),f.other,draft),/another connection/);
  assert.equal(f.records.has('a'.repeat(24)),false);
});
test('removing one account clears only its credential, drafts and outbox and rejects stale UI IDs',async()=>{
  const f=fixture();await f.workspace.removeConnection('b'.repeat(24));
  assert.deepEqual(f.cleared,[['credential','b'],['outbox','b'.repeat(24)],['drafts','b'.repeat(24)]]);
  assert.equal(f.workspace.snapshot().connections.length,1);assert.equal(f.workspace.hasConnection('a'.repeat(24)),true);
  assert.equal(f.a.calls.length,0);assert.equal(f.workspace.snapshot().channels.length,1);
  await assert.rejects(f.workspace.selectThread(f.other),/unavailable/);
  await assert.rejects(f.workspace.getModelSettings('b'.repeat(24)),/unavailable/);
});
test('removing primary leaves the second account available and routes its action using raw Thread ID',async()=>{
  const f=fixture();await f.workspace.removeConnection('primary');await f.workspace.stopThread(f.other);
  assert.equal(f.workspace.snapshot().connectionKey,'b'.repeat(24));assert.equal(f.workspace.snapshot().connections.length,1);
  assert.deepEqual(f.b.calls,[['stop','th_same0000']]);
});
test('connection status is account-specific; blocked/offline account does not change another account',()=>{
  const f=fixture();f.b.service.connectionState='blocked';f.b.service.connectionIssue='Pair this device again.';
  let s=f.workspace.snapshot();assert.equal(s.connections[0].state,'online');assert.equal(s.connections[1].state,'blocked');
  assert.equal(s.connections[1].detail,'Pair this device again.');f.b.service.connectionState='retrying';
  s=f.workspace.snapshot();assert.equal(s.connections[0].state,'online');assert.equal(s.connections[1].state,'retrying');
});
test('invalid connection input cannot persist a slot or replace existing clients',async()=>{
  const f=fixture();for(const bad of [{...request,baseUrl:'http://unsafe.example'},{...request,baseUrl:'https://user:password@example.test'},{...request,code:'invalid'},{...request,deviceName:''}])await assert.rejects(f.workspace.addConnection(bad));
  assert.equal(f.writes.length,0);assert.equal(f.workspace.snapshot().connections.length,2);assert.equal(f.a.calls.length,0);assert.equal(f.b.calls.length,0);
});
test('failed list write cannot start pairing or create an in-memory connection',async()=>{
  const f=fixture();f.workspace.index.save=async()=>{throw Error('fixture write failure');};
  await assert.rejects(f.workspace.addConnection({...request,baseUrl:'https://third.example.test'}));
  assert.equal(f.workspace.snapshot().connections.length,2);
});
test('New Project routes to explicit identity and reads back that same account, not the active account',async()=>{
  const f=fixture();
  f.b.client.createChannel=async(name,description)=>{f.b.calls.push(['project-create',name,description]);const value={id:'p_new',name,description};f.b.client.channels.set(value.id,value);return value;};
  f.b.client.getChannelInfo=async id=>{f.b.calls.push(['project-read',id]);return f.b.client.channels.get(id);};
  await f.workspace.createChannel('b'.repeat(24),{name:'Peer project',description:'Peer description'});
  assert.deepEqual(f.a.calls,[]);assert.deepEqual(f.b.calls,[['project-create','Peer project','Peer description'],['project-read','p_new']]);
  assert.equal(f.workspace.snapshot().channels.find(c=>c.id==='b'.repeat(24)+':p_new').name,'Peer project');
});
test('missing, removed and offline Project target identities never fall back to another account',async()=>{
  const f=fixture();let created=0;f.a.client.createChannel=f.b.client.createChannel=async()=>{created++;};
  await assert.rejects(f.workspace.createChannel('',{name:'Wrong',description:''}),/unavailable/);
  f.b.service.connectionState='retrying';await assert.rejects(f.workspace.createChannel('b'.repeat(24),{name:'Offline',description:''}),/unavailable/);
  await f.workspace.removeConnection('b'.repeat(24));await assert.rejects(f.workspace.createChannel('b'.repeat(24),{name:'Removed',description:''}),/unavailable/);
  assert.equal(created,0);
});
test('active connection changes during creation do not retarget readback; mismatched readback rejects success',async()=>{
  const f=fixture();f.b.client.createChannel=async(name,description)=>{await f.workspace.selectThread('th_same0000');const value={id:'p_new',name,description};f.b.client.channels.set(value.id,value);return value;};
  f.b.client.getChannelInfo=async id=>({...f.b.client.channels.get(id),name:'Unexpected'});
  await assert.rejects(f.workspace.createChannel('b'.repeat(24),{name:'Expected',description:''}),/not confirmed/);
  assert.equal(f.a.calls.length,0);assert.equal(f.b.service.selectedChannelId,'p');
});
test('connection removal during creation rejects late success without reading another account',async()=>{
  const f=fixture();let read=0;
  f.b.client.createChannel=async(name,description)=>{await f.workspace.removeConnection('b'.repeat(24));return {id:'p_new',name,description};};
  f.b.client.getChannelInfo=async()=>{read++;};
  await assert.rejects(f.workspace.createChannel('b'.repeat(24),{name:'Expected',description:''}),/not confirmed/);
  assert.equal(read,0);assert.equal(f.a.calls.length,0);
});
test('duplicate server address does not create another slot or exchange',async()=>{
  const f=fixture();await assert.rejects(f.workspace.addConnection(request),/already saved/);
  assert.equal(f.writes.length,0);assert.equal(f.workspace.snapshot().connections.length,2);
});
test('failed local cleanup retains a retryable identity and never clears a different account',async()=>{
  const f=fixture();let failed=true;
  f.b.service.outboxStore={async clear(id){if(failed){failed=false;throw Error('fixture cleanup failure');}f.cleared.push(['outbox',id]);}};
  f.records.set('a'.repeat(24),{th_same0000:{text:'primary preserved',attachments:[]}});
  await assert.rejects(f.workspace.removeConnection('b'.repeat(24)),/could not be completed/);
  assert.equal(f.writes.length,0);assert.equal(f.workspace.snapshot().connections[1].state,'blocked');
  await f.workspace.removeConnection('b'.repeat(24));
  assert.ok(f.cleared.some(([kind,id])=>kind==='drafts'&&id==='b'.repeat(24)));
  assert.equal(f.records.get('a'.repeat(24)).th_same0000.text,'primary preserved');
  assert.equal(f.b.service.forgettingId,undefined);
});
test('connection index read failure does not silently reset the list or permit overwriting it',async()=>{
  const f=fixture();f.workspace.ready=false;f.workspace.primary.initialize=async()=>{};
  f.workspace.index.load=async()=>{throw Error('fixture read failure');};await f.workspace.initialize();
  assert.match(f.workspace.snapshot().connectionsError,/could not be loaded/);
  await assert.rejects(f.workspace.addConnection({...request,baseUrl:'https://third.example.test'}),/unavailable/);
  await assert.rejects(f.workspace.removeConnection('primary'),/unavailable/);assert.equal(f.cleared.length,0);
});
test('connection name defaults to the host name; a local rename reaches rows, Projects and channel info, and blank restores it',async()=>{
  const f=fixture(),peer='b'.repeat(24);
  let s=f.workspace.snapshot(),row=s.connections.find(c=>c.id===peer);
  assert.equal(row.name,'second.example.test');assert.equal(row.defaultName,'second.example.test');assert.equal(row.customName,undefined);
  await f.workspace.renameConnection(peer,'  Work  ');
  assert.deepEqual(f.nameWrites.at(-1),{[peer]:'Work'});
  s=f.workspace.snapshot();row=s.connections.find(c=>c.id===peer);
  assert.equal(row.name,'Work');assert.equal(row.defaultName,'second.example.test');assert.equal(row.customName,true);
  assert.equal(s.channels.find(c=>c.id===peer+':p').connectionName,'Work');
  assert.equal(s.channels.find(c=>c.id==='p').connectionName,'first.example.test');
  assert.equal(f.workspace.snapshot(f.other).connectionName,'Work');
  f.b.client.getChannelInfo=async id=>f.b.client.channels.get(id);
  assert.equal((await f.workspace.getChannelInfo(peer+':p')).connectionName,'Work');
  await f.workspace.renameConnection(peer,'');
  assert.deepEqual(f.nameWrites.at(-1),{});assert.equal(f.workspace.snapshot().connections.find(c=>c.id===peer).name,'second.example.test');
});
test('invalid or unknown rename changes nothing; a damaged name file is never overwritten',async()=>{
  const f=fixture();
  await assert.rejects(f.workspace.renameConnection('b'.repeat(24),'x'.repeat(41)),/40 characters/);
  await assert.rejects(f.workspace.renameConnection('b'.repeat(24),'bad\u202ename'),/unsupported/);
  await assert.rejects(f.workspace.renameConnection('c'.repeat(24),'Ghost'),/unavailable/);
  assert.equal(f.nameWrites.length,0);
  const g=fixture();g.workspace.ready=false;g.workspace.primary.initialize=async()=>{};
  g.workspace.index.load=async()=>[];
  g.workspace.nameStore.load=async()=>{throw Error('fixture damaged names');};
  await g.workspace.initialize();
  assert.equal(g.workspace.snapshot().connections.find(c=>c.id==='primary').name,'first.example.test');
  await assert.rejects(g.workspace.renameConnection('primary','Home'),/could not be read/);assert.equal(g.nameWrites.length,0);
});
test('removing a renamed connection deletes only its name, so the slot starts with the host name again',async()=>{
  const f=fixture();await f.workspace.renameConnection('primary','Home');await f.workspace.renameConnection('b'.repeat(24),'Work');
  await f.workspace.removeConnection('primary');
  assert.deepEqual(f.nameWrites.at(-1),{['b'.repeat(24)]:'Work'});
  assert.equal(f.workspace.snapshot().connections[0].name,'Work');
});
test('Automations: jobs of every connection with qualified IDs, sorted; unsupported servers skipped; a lost job is missing', async()=>{
  const f=fixture();
  const job=(id,extra={})=>({id,name:id,schedule:'every 60m',state:'scheduled',enabled:true,running:false,failed:false,targets:[{channelId:'p',mode:'new'}],threadCount:1,unreadCount:0,...extra});
  f.a.client.supportsAutomations=true;f.b.client.supportsAutomations=true;
  f.a.client.automations=async()=>[job('job-a',{lastRunAt:'2026-10-11T01:00:00Z'})];
  f.b.client.automations=async()=>[job('job-a',{running:true}),job('job-b',{lastRunAt:'2026-10-11T02:00:00Z',targets:[{channelId:'p',mode:'thread',threadId:'th_same0000'}]})];
  let list=await f.workspace.automations();
  assert.equal(list.supported,true);assert.deepEqual(list.failed,[]);
  const other='b'.repeat(24);
  assert.deepEqual(list.automations.map(j=>j.id),[other+':job-a',other+':job-b','job-a']);
  assert.deepEqual(list.automations[1].targets,[{channelId:other+':p',mode:'thread',threadId:other+':th_same0000'}]);
  assert.equal(list.automations[2].connectionKey,'a'.repeat(24));
  // One server fails: its name is reported, the other server's jobs stay.
  f.b.client.automations=async()=>{throw new Error('offline');};
  list=await f.workspace.automations();
  assert.deepEqual(list.automations.map(j=>j.id),['job-a']);assert.equal(list.failed.length,1);
  // A server without the capability is not asked.
  f.b.client.supportsAutomations=false;f.a.client.supportsAutomations=false;
  list=await f.workspace.automations();assert.deepEqual(list,{supported:false,automations:[],failed:[],cursors:{},canCreate:false});
  f.b.client.supportsAutomations=true;
  const asked=[];
  f.b.client.automation=async(id,before)=>{asked.push([id,before]);return {automation:job(id),threads:[{id:'th_same0000',channelId:'p',title:'Run',runs:2,completedUnread:true,resultVersion:1,resultRef:3}],nextBefore:7};};
  const page=await f.workspace.automation(other+':job-b',9);
  assert.deepEqual(asked,[['job-b',9]]);assert.equal(page.state,'ok');assert.equal(page.automation.id,other+':job-b');
  assert.deepEqual(page.threads.map(t=>[t.id,t.channelId]),[[other+':th_same0000',other+':p']]);assert.equal(page.nextBefore,7);
  assert.deepEqual(await f.workspace.automation('job-a'),{state:'unsupported'});
  f.b.client.automation=async()=>{throw new HttpError(404,undefined,'/v1/automations/x');};
  assert.deepEqual(await f.workspace.automation(other+':job-b'),{state:'missing'});
  f.b.client.automation=async()=>{throw new HttpError(503,undefined,'/v1/automations/x');};
  await assert.rejects(f.workspace.automation(other+':job-b'));
});

test('Automations paging, controls and settings conversations route to the job server with qualified IDs', async()=>{
  const f=fixture(), other='b'.repeat(24);
  const job=(id,extra={})=>({id,name:id,schedule:'every 60m',state:'scheduled',enabled:true,running:false,failed:false,targets:[{channelId:'p',mode:'new'}],threadCount:1,unreadCount:0,controls:[],...extra});
  f.a.client.supportsAutomations=true;f.b.client.supportsAutomations=true;
  f.a.client.automations=async()=>[job('old-a')];
  f.b.client.supportsAutomationsPaged=true;f.b.client.supportsAutomationControls=true;f.b.client.supportsAutomationEditors=true;
  const asked=[];
  f.b.client.automationsPage=async({after})=>{asked.push(after??null);return after?{automations:[job('b2')],nextAfter:null}:{automations:[job('b1',{editorChannelId:'p',editorThreadId:'th_edit0000'})],nextAfter:'cur'};};
  let list=await f.workspace.automations();
  assert.deepEqual(list.automations.map(j=>j.id).sort(),[other+':b1','old-a']);
  assert.deepEqual(list.cursors,{[other]:'cur'});assert.equal(list.canCreate,true);
  const b1=list.automations.find(j=>j.id===other+':b1');assert.equal(b1.editorChannelId,other+':p');assert.equal(b1.editorThreadId,other+':th_edit0000');
  // Continuing asks only the connection with a cursor.
  list=await f.workspace.automations({[other]:'cur'});
  assert.deepEqual(asked,[null,'cur']);assert.deepEqual(list.automations.map(j=>j.id),[other+':b2']);assert.deepEqual(list.cursors,{});
  const controls=[];
  f.b.client.automationControl=async(id,name)=>{controls.push([id,name]);return job(id,{state:name==='pause'?'paused':'scheduled'});};
  f.b.client.setAutomationSchedule=async(id,value)=>{controls.push([id,'schedule',value]);return job(id,{schedule:value});};
  assert.equal((await f.workspace.controlAutomation(other+':b1','pause')).id,other+':b1');
  assert.equal((await f.workspace.controlAutomation(other+':b1','schedule',' every day at 9am ')).schedule,'every day at 9am');
  await assert.rejects(f.workspace.controlAutomation(other+':b1','schedule','  '));
  assert.deepEqual(controls,[['b1','pause'],['b1','schedule','every day at 9am']]);
  // A server without controls or editors is refused before any request.
  f.a.client.automationControl=async()=>{throw Error('must not be called');};
  await assert.rejects(f.workspace.controlAutomation('old-a','run'),/unavailable/);
  await assert.rejects(f.workspace.automationEditor('old-a'),/unavailable/);
  f.b.client.automationEditor=async id=>({id:'th_edit0000',channelId:'p',title:id+' · 设置',archived:false});
  assert.equal(await f.workspace.automationEditor(other+':b1'),other+':th_edit0000');
  // Delete goes to the job's own server with the raw ID; a server without controls is refused first.
  const deleted=[];f.b.client.deleteAutomation=async id=>{deleted.push(id);};
  await f.workspace.deleteAutomation(other+':b1');assert.deepEqual(deleted,['b1']);
  f.a.client.deleteAutomation=async()=>{throw Error('must not be called');};
  await assert.rejects(f.workspace.deleteAutomation('old-a'),/unavailable/);
});
test('message search: every connection that offers it, qualified IDs, merged by rank; refine only where offered', async()=>{
  const f=fixture(), asked=[];
  const hit=(id,rank,seq=rank*10)=>({thread_id:id,title:'T '+id,channel_id:'p',channel_name:'Shared Project',markers:[],seq,snippet:'s',rank});
  const api=(letter,{fast,ai,ready=true,available=true})=>({
    async search(q,labels){asked.push([letter,'search',q,[...labels]]);return {query:q,labels:[...labels],available,ready,items:fast};},
    async refine(q,labels){asked.push([letter,'refine',q]);if(ai instanceof Error)throw ai;return {query:q,labels:[...labels],available,items:ai.items,none:ai.none};}});
  Object.assign(f.a.client,{supportsSessionSearch:true,supportsSessionSearchRefine:true,sessionText:api('a',{fast:[hit('th_a1',1),hit('th_a2',2,null)],ai:{items:[hit('th_a2',1,null)],none:false},ready:false})});
  Object.assign(f.b.client,{supportsSessionSearch:true,supportsSessionSearchRefine:false,sessionText:api('b',{fast:[hit('th_b1',1)],ai:{items:[],none:true}})});
  const fast=await f.workspace.searchMessages('合规',['todo']);
  const B='b'.repeat(24)+':';
  assert.deepEqual(fast.items.map(i=>[i.threadId,i.rank,i.refSeq]),[['th_a1',1,10],[B+'th_b1',1,10],['th_a2',2,undefined]]);
  assert.equal(fast.items[1].channelId,B+'p'); assert.ok(fast.items[0].connectionName&&fast.items[1].connectionName);
  assert.equal(fast.indexing,true); assert.equal(fast.refined,false); assert.equal(fast.none,false); assert.deepEqual(fast.failed,[]);
  assert.deepEqual(asked.map(a=>a.slice(0,2).join()),['a,search','b,search']); assert.deepEqual(asked[0][3],['todo']);
  asked.length=0;
  const ai=await f.workspace.searchMessages('合规',[],true);
  assert.deepEqual(asked.map(a=>a.slice(0,2).join()).sort(),['a,refine','b,search']);
  assert.deepEqual(ai.items.map(i=>i.threadId),['th_a2',B+'th_b1']); assert.equal(ai.refined,true); assert.equal(ai.none,false);
  // none only when every server answered by AI found nothing.
  f.b.client.supportsSessionSearchRefine=true; f.a.client.sessionText=api('a',{fast:[],ai:{items:[],none:true}});
  const none=await f.workspace.searchMessages('knee',[],true);
  assert.equal(none.none,true); assert.deepEqual(none.items,[]);
  // A failed or down server is named; the others still answer.
  f.a.client.sessionText=api('a',{fast:[],ai:new Error('model down')}); f.b.client.sessionText=api('b',{fast:[],ai:{items:[],none:true},available:false});
  const down=await f.workspace.searchMessages('x',[],true);
  assert.equal(down.failed.length,2); assert.equal(down.none,false);
  f.a.client.supportsSessionSearch=false; f.b.client.supportsSessionSearch=false;
  assert.equal((await f.workspace.searchMessages('x',[])).supported,false);
});
