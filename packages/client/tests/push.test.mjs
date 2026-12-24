import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const bundle = await build({entryPoints:[new URL('../src/index.ts',import.meta.url).pathname],bundle:true,platform:'node',format:'cjs',write:false});
const module={exports:{}}; new Function('module','exports',bundle.outputFiles[0].text)(module,module.exports);
const {HermesClient,parsePushTarget,parsePushEvent,showsInForeground}=module.exports;

const INSTANCE='in_'+'a'.repeat(24);
const caps=extra=>({protocol:1,...extra});

test('push capability is parsed strictly and registration uses the install route', async () => {
  const calls=[];
  const client=new HermesClient({token:()=>'synthetic',requestTimeoutMs:200,socket:{connect:async()=>{throw new Error('offline');}},
    http:{request:async(method,path,token,body)=>{calls.push([method,path,body]);
      if(path==='/v1/capabilities') return {status:200,body:caps({push:{instance:INSTANCE,topic:'space.tuly.hermesapp'}})};
      if(method==='PUT') return {status:200,body:{registered:true,instance:INSTANCE}};
      return {status:200,body:{removed:true}};}}});
  await assert.rejects(client.registerPush('ios_x1234567',{token:'ab',environment:'production',topic:'space.tuly.hermesapp'}));
  await client.capabilities();
  assert.deepEqual({...client.pushTarget},{instance:INSTANCE,topic:'space.tuly.hermesapp'});
  const registration={token:'ab'.repeat(32),environment:'production',topic:'space.tuly.hermesapp'};
  assert.equal(await client.registerPush('ios_x1234567',registration),INSTANCE);
  await client.unregisterPush('ios_x1234567');
  assert.deepEqual(calls.slice(1),[['PUT','/v1/push/devices/ios_x1234567',registration],['DELETE','/v1/push/devices/ios_x1234567',undefined]]);
});

test('a server without push or with a malformed capability has no push target', () => {
  assert.equal(parsePushTarget(undefined),undefined);
  assert.equal(parsePushTarget({instance:'x',topic:'space.tuly.hermesapp'}),undefined);
  assert.equal(parsePushTarget({instance:INSTANCE,topic:'bad topic'}),undefined);
});

test('notification payloads are accepted only in the plugin shape', () => {
  const good={v:1,event:'result:r1',kind:'complete',instance:INSTANCE,thread:'th_1'};
  assert.deepEqual({...parsePushEvent(good)},{event:'result:r1',kind:'complete',instance:INSTANCE,thread:'th_1'});
  for (const bad of [null,{...good,v:2},{...good,instance:'in_x'},{...good,thread:'../x'},{...good,event:''}]) assert.equal(parsePushEvent(bad),null);
});

test('foreground rule: only the visible Session of the same connection is silent', () => {
  const visible={connection:'primary',thread:'th_a'};
  assert.equal(showsInForeground(true,visible,{connection:'primary',thread:'th_a'}),false);
  assert.equal(showsInForeground(true,visible,{connection:'primary',thread:'th_b'}),true);
  assert.equal(showsInForeground(true,visible,{connection:'b'.repeat(24),thread:'th_a'}),true);
  assert.equal(showsInForeground(false,visible,{connection:'primary',thread:'th_a'}),true);
  assert.equal(showsInForeground(true,null,{connection:'primary',thread:'th_a'}),true);
  assert.equal(showsInForeground(true,visible,{connection:null,thread:'th_a'}),true);
});

test('desktop presence: parsed with push only, reported with PUT, a no-op on servers without it', async () => {
  const calls=[];
  const make=extra=>new HermesClient({token:()=>'synthetic',requestTimeoutMs:200,socket:{connect:async()=>{throw new Error('offline');}},
    http:{request:async(method,path,token,body)=>{calls.push([method,path,body]);
      if(path==='/v1/capabilities') return {status:200,body:{protocol:1,...extra}};
      return {status:200,body:{active:body.active,ttl:90}};}}});
  const target={instance:INSTANCE,topic:'space.tuly.hermesapp'};
  const full=make({push:target,push_presence:{interval:30,ttl:90}}); await full.capabilities();
  assert.equal(full.pushPresenceInterval,30);
  await full.reportPresence(true); await full.reportPresence(false);
  assert.deepEqual(calls.filter(c=>c[1]==='/v1/push/presence'),[['PUT','/v1/push/presence',{active:true}],['PUT','/v1/push/presence',{active:false}]]);
  calls.length=0;
  for (const extra of [{push:target},{push_presence:{interval:30}},{push:target,push_presence:{interval:1}},{push:target,push_presence:true}]) {
    const c=make(extra); await c.capabilities(); assert.equal(c.pushPresenceInterval,undefined); await c.reportPresence(true);
  }
  assert.equal(calls.filter(c=>c[1]==='/v1/push/presence').length,0);
});
