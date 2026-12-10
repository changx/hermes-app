import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const state = { os: 'ios', scale: 1.1, fontScale: 1, commands: [], frames: new Map(), next: 0 };
globalThis.__entryTest = state;
globalThis.requestAnimationFrame = fn => { const id = ++state.next; state.frames.set(id, fn); return id; };
globalThis.cancelAnimationFrame = id => state.frames.delete(id);
const flush = () => { const jobs = [...state.frames.values()]; state.frames.clear(); jobs.forEach(fn => fn()); };
const mocks = {
  'react-native': `export const ActionSheetIOS={showActionSheetWithOptions(){}}; const s=globalThis.__entryTest; export const Platform={get OS(){return s.os}}; export const useWindowDimensions=()=>({fontScale:s.fontScale}); export const AccessibilityInfo={isReduceMotionEnabled:async()=>false,addEventListener:()=>({remove(){}})}; export const AppState={currentState:'active',addEventListener:(e,f)=>{s.appState=f;return {remove(){if(s.appState===f)s.appState=undefined;}}}}; export const Keyboard={isVisible:()=>false,metrics:()=>undefined,addListener:(e,f)=>{(s.keyboardEvents||(s.keyboardEvents={}))[e]=f;return {remove(){if(s.keyboardEvents[e]===f)delete s.keyboardEvents[e];}}}}; export const Alert={alert(){}}; export const ActivityIndicator='ActivityIndicator',Pressable='Pressable',RefreshControl='RefreshControl',ScrollView='ScrollView',View='View'; export const StyleSheet={create:x=>x,hairlineWidth:1};`,
  './FontSize': `export const Text='Text',TextInput='TextInput'; export const useFontSize=()=>({scale:globalThis.__entryTest.scale});`,
  'react-native-keyboard-controller': `import React from 'react'; export const KeyboardChatScrollView=React.forwardRef((p,r)=>{React.useImperativeHandle(r,()=>({scrollToEnd:o=>globalThis.__entryTest.commands.push(o),scrollTo:o=>globalThis.__entryTest.commands.push({to:o.y,animated:o.animated})}));return React.createElement('ChatScroll',p,p.children);}); export const KeyboardGestureArea='KeyboardGestureArea',KeyboardStickyView='KeyboardStickyView'; export const useReanimatedKeyboardAnimation=()=>({height:{value:0},progress:{value:0}}); export const useKeyboardHandler=handlers=>{globalThis.__entryTest.keyboard=handlers;};`,
  'react-native-reanimated': `const fade={duration:()=>fade,reduceMotion:()=>fade,easing:()=>fade}; export const FadeIn=fade,LinearTransition=fade,Easing={out:x=>x,cubic:'cubic'},withTiming=x=>x,ReduceMotion={System:'System'},runOnJS=x=>x,useSharedValue=x=>({value:x}); export default {View:'AnimatedView'};`,
  'react-native-safe-area-context': `export const useSafeAreaInsets=()=>({bottom:0});`,
  'expo-blur': `export const BlurTargetView='BlurTargetView',BlurView='BlurView';`,
  './MessageContent': `export const MessageContent='MessageContent',copyMessageText=()=>{};`,
  './WorkChevron': `export const WorkChevron='WorkChevron';`,
  './MessageTime': `export const MessageTime='MessageTime';`,
  './MessageToolbar': `export const MessageToolbar='MessageToolbar',MessageCopyButton='MessageCopyButton',SideMark='SideMark';`,
  './ExternalMark': `export const ExternalMark='ExternalMark';`,
  './sessionNavigation': `const s=globalThis.__entryTest; export const useSessionNavigation=()=>({link:h=>{(s.links||(s.links=[])).push(h)},thread(){}});`,
};
const bundle = await build({ entryPoints: [new URL('../src/ChatTimeline.tsx', import.meta.url).pathname], bundle: true, platform: 'node', format: 'cjs', write: false, external: ['react'], plugins: [{ name: 'native-test-boundary', setup(b) {
  b.onResolve({filter: /.*/}, args => mocks[args.path] ? {path:args.path,namespace:'mock'} : undefined);
  b.onLoad({filter: /.*/,namespace:'mock'}, args => ({contents:mocks[args.path],loader:'js'}));
}}] });
const mod = {exports:{}}; new Function('module','exports','require',bundle.outputFiles[0].text)(mod,mod.exports,require);
const ChatTimeline = mod.exports.ChatTimeline;
const defaults = { active:true,threadId:'t',rows:[],text:'',onText(){},onSend(){},receipts:[],interactions:[],answers:{},onAnswerText(){},onAnswer(){},onCancel(){},onStop(){},busy:false };
const rows = [{key:'u1',role:'user',text:'Synthetic history',refSeq:1}];
const labels = root => root.root.findAllByType('Text').map(node => node.props.children).filter(value => typeof value === 'string');
test('Agent response Working is visible before output, merges once and disappears on final', async () => {
  const user = {key:'u',role:'user',text:'Request',optimistic:true,status:'sending',timestamp:1700000000};
  const root = await mount({rows:[user]});
  try {
    assert.equal(labels(root).filter(label=>label==='Working').length,1);
    const receipt = {id:'r',thread_id:'t',client_message_id:'u',state:'running',processing:'running',durable:true};
    const process = {key:'a',role:'assistant',text:'Public explanation',timestamp:1700000002};
    await act(async()=>root.update(React.createElement(ChatTimeline,{...defaults,rows:[{...user,status:'accepted',receipt},process],receipts:[receipt]})));
    assert.equal(labels(root).filter(label=>label==='Working').length,1);
    const final = {key:'f',role:'assistant',displayKind:'final',text:'Result',timestamp:1700000010};
    await act(async()=>root.update(React.createElement(ChatTimeline,{...defaults,rows:[user,process,final]})));
    assert.equal(labels(root).filter(label=>label==='Working').length,0);
    assert.ok(labels(root).some(label=>label.startsWith('Worked for ')));
  } finally { await act(async()=>root.unmount()); }
});
test('user metadata moves below content, dates group days, and normal reaction is absent', async () => {
  const timestamp = new Date(2026,9,5,22,11).getTime()/1000;
  const user = {key:'u',role:'user',text:'Request',timestamp,reactionSlot:true,reaction:{emoji:'✅',label:'Completed'},receipt:{state:'completed',processing:'completed'}};
  const root = await mount({rows:[user,{...user,key:'u2',timestamp:timestamp+60},{...user,key:'u3',timestamp:timestamp+86400}]});
  try {
    assert.ok(!labels(root).some(label=>label.includes('Completed')));
    const dates=root.root.findAllByProps({testID:'chat-date-separator'});
    assert.equal(dates.length,2);
    const times=root.root.findAllByType('MessageTime');
    assert.equal(times.length,3);assert.ok(times.every(node=>node.props.clockOnly===true));
    const metadata=root.root.findAllByProps({testID:'user-message-time'});
    assert.equal(metadata.length,3);
    const copies=root.root.findAllByType('MessageCopyButton');
    assert.equal(copies.length,3);assert.ok(copies.every(node=>node.props.text==='Request'));
    for (const node of metadata) {
      const siblings=node.parent.children;
      assert.ok(siblings.findIndex(x=>typeof x==='object'&&x.type==='MessageContent')<siblings.indexOf(node));
      assert.equal(node.props.style.justifyContent,'flex-end');
      // Order: reserved Cancel space (invisible placeholder when not queued), copy, time.
      assert.equal(node.children[0].props.testID,'user-message-cancel-slot');
      assert.equal(node.children[0].props.importantForAccessibility,'no-hide-descendants');
      assert.equal(node.children[1].type,'MessageCopyButton');
      assert.equal(node.children[2].type,'MessageTime');
    }
  } finally { await act(async()=>root.unmount()); }
});
test('user message copy button copies the original text and yields to the failed-message actions', async () => {
  const raw = '  **原文** `code`\n- item  ';
  const root = await mount({rows:[{key:'u',role:'user',text:raw,timestamp:1700000000},{key:'local:f',role:'user',text:'Failed',timestamp:1700000001,optimistic:true,status:'blocked'},{key:'a',role:'assistant',displayKind:'final',text:'Reply',timestamp:1700000002}]});
  try {
    const copies=root.root.findAllByType('MessageCopyButton');
    assert.deepEqual(copies.map(node=>node.props.text),[raw]);
  } finally { await act(async()=>root.unmount()); }
});
test('failed send has no Working; abnormal processing remains a plain warning', async () => {
  for(const row of [
    {key:'u',role:'user',text:'Request',optimistic:true,status:'blocked',sendError:'Not sent.'},
    {key:'u',role:'user',text:'Request',reactionSlot:true,reaction:{emoji:'⚠️',label:'Outcome unknown'},receipt:{state:'unknown',processing:'unknown'}},
  ]) {
    const root=await mount({rows:[row]});
    try {assert.ok(!labels(root).includes('Working'));if(row.reaction)assert.ok(labels(root).includes('Outcome unknown'));}
    finally {await act(async()=>root.unmount());}
  }
});
test('receipt lifecycle, approvals and direct replies stop or retain the single response heading correctly', async () => {
  const user={key:'u',role:'user',text:'Request',status:'accepted'};
  for (const [state,processing,expected] of [['queued',null,1],['running','running',1],['running','completed',0],['running','failed',0],['unknown','unknown',0],['interrupted','interrupted',0],['received',null,0]]) {
    const receipt={id:'r',thread_id:'t',client_message_id:'u',durable:true,state,processing};
    const root=await mount({rows:[{...user,receipt}],receipts:[receipt]});
    try {assert.equal(labels(root).filter(x=>x==='Working').length,expected,`${state}/${processing}`);}
    finally {await act(async()=>root.unmount());}
  }
  const receipt={id:'r',thread_id:'t',client_message_id:'u',durable:true,state:'running',processing:'running'};
  const root=await mount({rows:[{...user,receipt}],receipts:[receipt],interactions:[{id:'i',thread_id:'t',receipt_id:'r',state:'pending',kind:'approval',prompt:'Approve?',choices:['Approve']}]});
  try {assert.ok(!labels(root).includes('Working'));}
  finally {await act(async()=>root.unmount());}
  const directRoot=await mount({rows:[{...user,receipt},{key:'d',role:'assistant',text:'Direct answer',displayKind:'direct'}],receipts:[receipt]});
  try {assert.ok(!labels(directRoot).includes('Working'));assert.ok(!labels(directRoot).some(x=>x.startsWith('Worked')));}
  finally {await act(async()=>directRoot.unmount());}
});
async function mount(extra={}) { state.commands=[];state.frames.clear();let root;await act(async()=>{root=create(React.createElement(ChatTimeline,{...defaults,...extra}));});return root; }
const list = root => root.root.findByType('ChatScroll');
const geometry = (y, height=2000, viewport=500) => ({nativeEvent:{contentOffset:{y},contentSize:{height},layoutMeasurement:{height:viewport}}});
const measure = async root => { await act(async()=>{list(root).props.onLayout({nativeEvent:{layout:{height:500}}});list(root).props.onContentSizeChange(300,2000);list(root).props.onScroll(geometry(1500));});flush();state.commands=[]; };
const readOlder = async root => { await act(async()=>{list(root).props.onScrollBeginDrag();list(root).props.onScroll(geometry(900));list(root).props.onScrollEndDrag(geometry(900));});flush();state.commands=[]; };
test('render window: a long Session mounts the latest rows, then earlier rows near the top, with no pull-to-load control',async()=>{
  const many=Array.from({length:300},(_,i)=>({key:'m'+i,role:i%2?'assistant':'user',text:'Row '+i,refSeq:i+1}));
  const root=await mount({rows:many});
  try {
    const bodies=()=>root.root.findAllByType('MessageContent').map(n=>n.props.text);
    assert.equal(bodies().length,60,'opens with the latest rows');
    assert.equal(bodies()[59],'Row 299');
    assert.equal(list(root).props.refreshControl,undefined);
    assert.ok(!labels(root).some(x=>/earlier messages|Release to load|Loading history/.test(x)));
    assert.deepEqual(list(root).props.maintainVisibleContentPosition,{minIndexForVisible:0},'native position keeping while rows remain unmounted');
    await act(async()=>{list(root).props.onLayout({nativeEvent:{layout:{height:500}}});list(root).props.onScroll(geometry(3000,6000));});
    assert.equal(bodies().length,60,'far from the top: no new rows');
    await act(async()=>root.update(React.createElement(ChatTimeline,{...defaults,rows:[...many,{key:'new',role:'assistant',text:'New row',refSeq:301}]})));
    assert.equal(bodies().length,61,'a new row at the end keeps the start');
    for(let i=0;i<8;i++) await act(async()=>list(root).props.onScroll(geometry(100,6000)));
    assert.equal(bodies().length,301,'near the top, earlier batches mount until the first row');
    assert.equal(bodies()[0],'Row 0');
    assert.deepEqual(list(root).props.maintainVisibleContentPosition,{minIndexForVisible:0},'position keeping stays on after the last batch');
  } finally { await act(async()=>root.unmount()); }
});
test('render window: a short page fills, a short Session mounts every row, a source target mounts its rows',async()=>{
  const many=Array.from({length:300},(_,i)=>({key:'m'+i,role:i%2?'assistant':'user',text:'Row '+i,refSeq:i+1}));
  const short=await mount({rows:many.slice(0,10)});
  try {
    assert.equal(short.root.findAllByType('MessageContent').length,10);
    assert.equal(list(short).props.maintainVisibleContentPosition,undefined,'a short Session keeps plain scrolling');
  } finally { await act(async()=>short.unmount()); }
  const filling=await mount({rows:many});
  try {
    await act(async()=>{list(filling).props.onLayout({nativeEvent:{layout:{height:900}}});list(filling).props.onContentSizeChange(300,1200);});
    assert.equal(filling.root.findAllByType('MessageContent').length,100,'a page that is near the top at its end mounts the next batch');
  } finally { await act(async()=>filling.unmount()); }
  const target=await mount({rows:many,targetRef:41,position:{following:false}});
  try {
    const bodies=target.root.findAllByType('MessageContent').map(n=>n.props.text);
    assert.equal(bodies[0],'Row 30','the target mounts with ten rows above it');
    assert.ok(bodies.includes('Row 40'));
  } finally { await act(async()=>target.unmount()); }
});
test('empty loading page receives first history and follows without a content-size event',async()=>{
  const root=await mount({position:{following:true}});
  await act(async()=>root.update(React.createElement(ChatTimeline,{...defaults,rows,position:{following:true}})));
  flush();assert.deepEqual(state.commands,[{animated:false}]);
  await act(async()=>root.unmount());
});
test('source target scrolls to its measured row and never to the bottom',async()=>{
  const many=[{key:'a',role:'user',text:'A',refSeq:1},{key:'b',role:'assistant',text:'B',refSeq:2},{key:'c',role:'user',text:'C',refSeq:3}];
  const root=await mount({rows:many,targetRef:2,position:{following:false}});
  const cells=list(root).findAll(n=>n.type==='View'&&typeof n.props.onLayout==='function'&&n.parent===list(root));
  await act(async()=>{list(root).props.onLayout({nativeEvent:{layout:{height:500}}});cells.forEach((c,i)=>c.props.onLayout({nativeEvent:{layout:{y:i*400,height:400}}}));});
  flush();assert.deepEqual(state.commands,[{to:388,animated:false}]);
  await act(async()=>root.unmount());
});
test('visible refs come from measured row frames and scroll offset',async()=>{
  const seen=[];const many=Array.from({length:6},(_,i)=>({key:'m'+i,role:'user',text:'Row '+i,refSeq:i+1}));
  const root=await mount({rows:many,onVisibleRefs:refs=>seen.push(refs)});
  const cells=list(root).findAll(n=>n.type==='View'&&typeof n.props.onLayout==='function'&&n.parent===list(root));
  await act(async()=>{list(root).props.onLayout({nativeEvent:{layout:{height:500}}});cells.forEach((c,i)=>c.props.onLayout({nativeEvent:{layout:{y:i*300,height:300}}}));});
  assert.deepEqual(seen.at(-1),[1,2]);
  await act(async()=>list(root).props.onScroll(geometry(700,1800)));
  assert.deepEqual(seen.at(-1),[3,4]);
  await act(async()=>root.unmount());
});
test('delayed rich-content growth still follows when onScroll reports the new height first',async()=>{
  const root=await mount({rows});await measure(root);
  list(root).props.onScroll(geometry(1500,2300));
  list(root).props.onContentSizeChange(300,2300);flush();
  assert.deepEqual(state.commands,[{animated:false}]);state.commands=[];
  list(root).props.onScroll(geometry(1800,2600));flush();
  assert.deepEqual(state.commands,[{animated:false}],'geometry event alone also reconciles');
  await act(async()=>root.unmount());
});
test('viewport and controller inset changes follow; keyboard motion defers the correction',async()=>{
  const root=await mount({rows});await measure(root);
  await act(async()=>list(root).props.onLayout({nativeEvent:{layout:{height:400}}}));flush();
  assert.deepEqual(state.commands,[{animated:false}]);state.commands=[];
  state.keyboard.onStart({height:300});list(root).props.onContentInsetChange({bottom:300});flush();
  assert.deepEqual(state.commands,[]);
  state.keyboard.onEnd({height:300});flush();assert.deepEqual(state.commands,[{animated:false}]);
  await act(async()=>root.unmount());
});
test('send while reading resumes follow after optimistic row commit, even with unchanged extent',async()=>{
  const ref=React.createRef();const root=await mount({rows,ref});await measure(root);await readOlder(root);
  await act(async()=>ref.current.followLatest());assert.deepEqual(state.commands,[{animated:true}]);flush();state.commands=[];
  await act(async()=>root.update(React.createElement(ChatTimeline,{...defaults,ref,rows:[...rows,{key:'u2',role:'user',text:'New local input'}]})));
  flush();assert.deepEqual(state.commands,[{animated:false}]);
  await act(async()=>root.unmount());
});
test('scrolling down near the end does not snap; reaching the end rejoins follow',async()=>{
  const root=await mount({rows});await measure(root);await readOlder(root);
  const latestShown=()=>root.root.findAllByProps({accessibilityLabel:'Jump to latest ↓'}).length>0;
  // Slow drag down to 40pt above the end, released without momentum.
  await act(async()=>{list(root).props.onScrollBeginDrag();list(root).props.onScroll(geometry(1460));list(root).props.onScrollEndDrag({nativeEvent:{contentOffset:{y:1460},velocity:{y:0}}});});
  assert.equal(latestShown(),true);
  list(root).props.onContentSizeChange(300,2000);list(root).props.onLayout({nativeEvent:{layout:{height:500}}});flush();
  assert.deepEqual(state.commands,[],'near-end reading position is kept');
  await act(async()=>{list(root).props.onScrollBeginDrag();list(root).props.onScroll(geometry(1500));list(root).props.onScrollEndDrag({nativeEvent:{contentOffset:{y:1500},velocity:{y:0}}});});
  assert.equal(latestShown(),false);
  list(root).props.onContentSizeChange(300,2100);flush();
  assert.deepEqual(state.commands,[{animated:false}],'follow resumes at the real end');
  await act(async()=>root.unmount());
});
test('reading, new drag and inactive routes suppress pending content and geometry corrections',async()=>{
  const root=await mount({rows});await measure(root);
  list(root).props.onContentSizeChange(300,2300);list(root).props.onScrollBeginDrag();flush();assert.deepEqual(state.commands,[]);
  await act(async()=>list(root).props.onScrollEndDrag(geometry(1500,2300)));
  await readOlder(root);list(root).props.onContentSizeChange(300,2500);flush();assert.deepEqual(state.commands,[]);
  await act(async()=>root.update(React.createElement(ChatTimeline,{...defaults,rows,active:false})));
  list(root).props.onContentSizeChange(300,3000);list(root).props.onLayout({nativeEvent:{layout:{height:400}}});flush();assert.deepEqual(state.commands,[]);
  await act(async()=>root.unmount());
});
test('six visible lines scale with app and system fonts; overflow keeps complete editable text',async()=>{
  const text=Array.from({length:9},(_,i)=>`Line ${i}`).join('\n');
  for(const os of ['ios','android'])for(const scale of [1,1.1,1.15,1.3])for(const fontScale of [1,1.5]){
    Object.assign(state,{os,scale,fontScale});let changed;
    const root=await mount({text,onText:value=>{changed=value;}});
    const input=root.root.findByProps({accessibilityLabel:'Message text'});
    const style=Object.assign({},...input.props.style);
    assert.equal(style.maxHeight,style.lineHeight*scale*fontScale*6);
    assert.equal(input.props.scrollEnabled,true);assert.equal(input.props.value,text);
    input.props.onChangeText(text+'\nMore');assert.equal(changed,text+'\nMore');
    assert.equal(root.root.findAllByType('Pressable').find(x=>x.props.onPress&&!x.props.accessibilityLabel)?.props.style.maxHeight,undefined);
    await act(async()=>root.unmount());
  }
  Object.assign(state,{os:'ios',scale:1.1,fontScale:1});
});
test('empty iOS composer retains single-line reset; Android does not get fixed native lines',async()=>{
  for(const os of ['ios','android']){state.os=os;const root=await mount();assert.equal(root.root.findByProps({accessibilityLabel:'Message text'}).props.numberOfLines,os==='ios'?1:undefined);await act(async()=>root.unmount());}
});

test('ChatGPT-style composer: collapsed pill, focus expands in place, round send reflects draft',async()=>{
  state.os='ios';
  const flat=x=>Object.assign({},...[x].flat(Infinity).filter(Boolean));
  const root=await mount();
  const card=()=>flat(root.root.findByProps({testID:'composer-card'}).props.style);
  const send=()=>root.root.findByProps({accessibilityLabel:'Send'});
  const input=root.root.findByProps({accessibilityLabel:'Message text'});
  assert.equal(card().borderRadius,24);assert.equal(card().marginHorizontal,12);
  // Focus changes animate the card frame, the text and the tool row.
  const cardNode=root.root.findByProps({testID:'composer-card'});
  assert.equal(typeof cardNode.props.layout,'function');
  // The card grows upward: it starts at the old height on the new bottom edge.
  const grow=cardNode.props.layout({currentOriginX:12,currentOriginY:30,currentWidth:400,currentHeight:48,targetOriginX:12,targetOriginY:30,targetWidth:400,targetHeight:88});
  assert.deepEqual(grow.initialValues,{originX:12,originY:70,width:400,height:48});
  assert.deepEqual(grow.animations,{originX:12,originY:30,width:400,height:88});
  assert.ok(root.root.findByProps({testID:'composer-text'}).props.layout);
  assert.ok(root.root.findByProps({testID:'composer-tools'}).props.layout);
  assert.equal(send().props.disabled,true);assert.equal(flat(send().props.style).backgroundColor,'#d7d7d9');
  await act(async()=>input.props.onFocus());
  // Same width focused and not focused.
  assert.equal(card().marginHorizontal,12);
  // Same native input node: focus change never remounts the TextInput.
  assert.equal(root.root.findByProps({accessibilityLabel:'Message text'}),input);
  await act(async()=>root.update(React.createElement(ChatTimeline,{...defaults,text:'hi'})));
  assert.equal(send().props.disabled,false);assert.equal(flat(send().props.style).backgroundColor,'#1f2329');
  await act(async()=>root.root.findByProps({accessibilityLabel:'Message text'}).props.onBlur());
  assert.equal(card().marginHorizontal,12);
  await act(async()=>root.unmount());
});

test('final replies carry the message toolbar; Retry only on the latest reply with no later input',async()=>{
  const actions={branch:async()=>{},exportMessage(){},retry(){}};
  const turn=(n,final=true)=>[{key:`u${n}`,role:'user',text:`Q${n}`,refSeq:n*10},{key:`f${n}`,role:'assistant',displayKind:final?'final':undefined,text:`A${n}`,refSeq:n*10+1}];
  const root=await mount({rows:[...turn(1),...turn(2)],messageActions:actions});
  try{
    const bars=root.root.findAllByType('MessageToolbar');
    assert.deepEqual(bars.map(b=>[b.props.row.key,b.props.canRetry,b.props.actions===actions]),[['f1',false,true],['f2',true,true]]);
    // A later input (queued follow-up) moves Retry away from the old reply.
    await act(async()=>root.update(React.createElement(ChatTimeline,{...defaults,rows:[...turn(1),...turn(2),{key:'u3',role:'user',text:'next',refSeq:30}],messageActions:actions})));
    assert.deepEqual(root.root.findAllByType('MessageToolbar').map(b=>b.props.canRetry),[false,false]);
    // Interim (non-final) assistant rows get no toolbar; no actions, no toolbar.
    await act(async()=>root.update(React.createElement(ChatTimeline,{...defaults,rows:[...turn(1,false)],messageActions:actions})));
    assert.equal(root.root.findAllByType('MessageToolbar').length,0);
    await act(async()=>root.update(React.createElement(ChatTimeline,{...defaults,rows:[...turn(1)]})));
    assert.equal(root.root.findAllByType('MessageToolbar').length,0);
  }finally{await act(async()=>root.unmount());}
});

test('branch notices render their session link as a tappable span',async()=>{
  state.links=[];
  const notice={key:'n',role:'system',displayKind:'system_notice',text:'Branched to [Plan (branch)](hermesapp://session/th_abc123) now',refSeq:5};
  const root=await mount({rows:[notice]});
  try{
    const link=root.root.findAll(n=>n.type==='Text'&&n.props.accessibilityRole==='link');
    assert.equal(link.length,1);assert.equal(link[0].props.children,'Plan (branch)');
    link[0].props.onPress();
    assert.deepEqual(state.links,['hermesapp://session/th_abc123']);
    const box=root.root.find(n=>typeof n.props.accessibilityLabel==='string'&&n.props.accessibilityLabel.startsWith('System notice'));
    assert.equal(box.props.accessibilityLabel,'System notice: Branched to Plan (branch) now');
  }finally{await act(async()=>root.unmount());}
});
test('Stop is an icon + label pill right after the running indicator, not pinned to the right', async () => {
  const receipt = {id:'r',thread_id:'t',client_message_id:'u',state:'running',processing:'running',durable:true};
  let stops = 0;
  const root = await mount({rows, receipts:[receipt], onStop(){ stops++; }, typingIndicator: React.createElement('Indicator')});
  try {
    const stop = root.root.findAll(n => n.type === 'Pressable' && n.props.accessibilityLabel === 'Stop')[0];
    assert.ok(stop, 'stop button');
    const row = stop.parent;
    const order = row.children.map(child => child.type === 'Pressable' ? 'stop' : child.findAllByType('Indicator').length ? 'indicator' : '?');
    assert.deepEqual(order, ['indicator', 'stop'], 'stop follows the indicator');
    const style = Object.assign({}, ...[row.props.style].flat());
    assert.equal(style.justifyContent, undefined); assert.equal(style.gap, 10);
    const indicator = Object.assign({}, ...[row.children[0].props.style].flat());
    assert.equal(indicator.flex, undefined, 'indicator no longer fills the row');
    assert.deepEqual(stop.findAllByType('Text').map(t => t.props.children), ['Stop']);
    assert.ok(stop.props.hitSlop >= 8);
    const pill = Object.assign({}, ...stop.props.style({ pressed: false }).filter(Boolean));
    assert.equal(pill.borderRadius, pill.height / 2); assert.equal(pill.backgroundColor, undefined);
    await act(async () => stop.props.onPress());
    assert.equal(stops, 1);
  } finally { await act(async () => root.unmount()); }
});

test('a tap on the session page ends input; buttons and links keep it', async () => {
  const root = await mount({rows});
  try { assert.equal(list(root).props.keyboardShouldPersistTaps, 'handled'); }
  finally { await act(async () => root.unmount()); }
});

test('dock returns to the bottom after the keyboard hides, even when hide events are lost', async () => {
  const root = await mount({rows});
  const dock = () => root.root.findByProps({testID:'composer-dock'}).props.enabled;
  const input = () => root.root.findByProps({accessibilityLabel:'Message text'});
  const card = () => root.root.findByProps({testID:'composer-tools'}).props.style;
  const expanded = () => ![card()].flat(Infinity).some(x => x && x.position === 'absolute');
  try {
    assert.equal(dock(), false, 'no input: dock sits at the bottom');
    await act(async () => input().props.onFocus());
    assert.equal(dock(), true); assert.equal(expanded(), true);
    // Keyboard hidden while the input still has focus (hardware keyboard, Android back): keep following.
    await act(async () => state.keyboard.onEnd({height:0}));
    assert.equal(dock(), true);
    // Blur starts the hide animation: the dock keeps following until the hide settles.
    await act(async () => input().props.onBlur());
    assert.equal(dock(), true); assert.equal(expanded(), false);
    await act(async () => state.keyboard.onEnd({height:0}));
    assert.equal(dock(), false, 'controller hide settles the dock');
    // Lost controller events: RN keyboardDidHide alone releases the dock.
    await act(async () => input().props.onFocus()); await act(async () => input().props.onBlur());
    assert.equal(dock(), true);
    await act(async () => state.keyboardEvents.keyboardDidHide());
    assert.equal(dock(), false, 'RN hide releases the dock');
    // Both hide paths lost while the App was away: returning to foreground releases it.
    await act(async () => input().props.onFocus()); await act(async () => state.appState('inactive')); await act(async () => input().props.onBlur());
    assert.equal(dock(), true);
    await act(async () => state.appState('active'));
    assert.equal(dock(), false, 'foreground return releases the dock');
    // A keyboard that starts opening always takes the dock with it.
    await act(async () => state.keyboard.onStart({height:300}));
    assert.equal(dock(), true);
    await act(async () => state.keyboard.onEnd({height:0}));
    assert.equal(dock(), false);
  } finally { await act(async () => root.unmount()); }
  assert.equal(state.keyboardEvents.keyboardDidHide, undefined, 'listener removed on unmount');
});

test('a focused answer field holds the dock; a removed request releases it', async () => {
  const clarify = {id:'c1',thread_id:'t',receipt_id:'r',state:'pending',kind:'clarify',prompt:'Which?',choices:[]};
  const root = await mount({rows, interactions:[clarify]});
  const dock = () => root.root.findByProps({testID:'composer-dock'}).props.enabled;
  try {
    await act(async () => root.root.findByProps({accessibilityLabel:'Your answer'}).props.onFocus());
    await act(async () => state.keyboardEvents.keyboardDidHide());
    assert.equal(dock(), true, 'focused answer keeps the dock');
    // The request settles and its field unmounts without a blur.
    await act(async () => root.update(React.createElement(ChatTimeline, {...defaults, rows, interactions:[]})));
    await act(async () => state.keyboard.onEnd({height:0}));
    assert.equal(dock(), false);
  } finally { await act(async () => root.unmount()); }
});

test('a composer line wrap with the keyboard open does not resize the keyboard accessory offset', async () => {
  const root = await mount({rows});
  const offset = () => root.root.findByType('KeyboardGestureArea').props.offset;
  const card = () => root.root.findAll(node => typeof node.type === 'function' && node.type.name === 'ComposerCard')[0];
  const layout = async height => act(async () => card().props.onLayout({nativeEvent:{layout:{x:0,y:0,width:390,height}}}));
  try {
    await layout(44);
    assert.equal(offset(), 58, 'keyboard closed: offset follows the composer');
    await act(async () => state.keyboard.onEnd({height:336}));
    await layout(66);
    await layout(88);
    assert.equal(offset(), 58, 'keyboard open: a line wrap keeps the offset');
    await act(async () => state.keyboard.onEnd({height:0}));
    assert.equal(offset(), 102, 'keyboard closed: the offset takes the current composer height');
    await act(async () => state.keyboard.onEnd({height:336}));
    await layout(44);
    await act(async () => state.keyboardEvents.keyboardDidHide());
    assert.equal(offset(), 58, 'RN hide alone also releases the offset');
  } finally { await act(async () => root.unmount()); }
});

test('bridged session: the dock names the chat above the input card; a sent input shows its chat number by the time', async () => {
  const target = { service: 'Telegram', name: 'James', account: 'jacob', group: false, label: 'To James on Telegram', sender: 'as jacob',
    placeholder: 'Message James on Telegram', hint: 'Messages you send here go to James on Telegram, from the account jacob.' };
  const sent = { key: 'local:m1', role: 'user', text: 'v2 直发测试', refSeq: 2, sentId: 39, timestamp: 1700000000, reactionSlot: true };
  const plain = { key: 'local:m2', role: 'user', text: 'not sent yet', timestamp: 1700000001, reactionSlot: true };
  const root = await mount({ rows: [sent, plain], composerTarget: target });
  try {
    const row = root.root.findByProps({ testID: 'composer-target' });
    assert.equal(row.props.accessibilityLabel, target.hint);
    assert.deepEqual(row.findAllByType('Text').map(node => node.props.children), ['To James on Telegram', 'as jacob']);
    assert.equal(row.findAllByType('ExternalMark').length, 1);
    assert.equal(root.root.findByProps({ accessibilityLabel: 'Message text' }).props.placeholder, 'Message James on Telegram');
    // The row is in the dock, before the input card.
    const dock = root.root.findByProps({ testID: 'composer-dock' });
    const order = dock.findAll(node => node.props.testID === 'composer-target' || node.props.testID === 'composer-card').map(node => node.props.testID);
    assert.deepEqual([...new Set(order)], ['composer-target', 'composer-card']);
    const marks = root.root.findAll(node => node.props.testID === 'user-message-sent' && node.type === 'Text');
    assert.deepEqual(marks.map(node => [node.props.children.join(''), node.props.accessibilityLabel]), [['#39', 'Sent as message 39']]);
    // The mark sits in the time row, between Copy and the time.
    const time = root.root.findAll(node => node.props.testID === 'user-message-time' && node.type === 'View')[0];
    assert.deepEqual(time.props.children.flat().filter(Boolean).map(node => node.props.testID ?? node.type), ['user-message-cancel-slot', 'MessageCopyButton', 'user-message-sent', 'MessageTime']);
    // The number arrives after the row is shown: the row draws again.
    await act(async () => root.update(React.createElement(ChatTimeline, { ...defaults, rows: [sent, { ...plain, refSeq: 5, sentId: 40 }], composerTarget: target })));
    assert.equal(root.root.findAll(node => node.props.testID === 'user-message-sent' && node.type === 'Text').length, 2);
  } finally { await act(async () => root.unmount()); }
  const normal = await mount({ rows: [plain] });
  try {
    assert.equal(normal.root.findAll(node => node.props.testID === 'composer-target').length, 0);
    assert.equal(normal.root.findByProps({ accessibilityLabel: 'Message text' }).props.placeholder, 'Message…');
  } finally { await act(async () => normal.unmount()); }
});

const mentionMembers = [
  { id: '1', name: 'Sir James', username: 'other', insert: '@other' },
  { id: '123', name: 'James Bond', username: 'atualu', insert: '@atualu' },
  { id: '456', name: '小梅', username: null, insert: '@小梅' },
  { id: '789', name: 'James Bond', username: null, insert: '@789' },
  ...Array.from({length:8},(_,i)=>({id:String(1000+i),name:'Member '+i,username:null,insert:'@'+(1000+i)})),
];
async function mentionComposer(extra = {}) {
  let root, text = '', props = extra, sends = 0;
  const show = () => root.update(React.createElement(ChatTimeline, { ...defaults, ...props, text,
    onText: value => { text = value; show(); }, onSend: () => { sends++; } }));
  await act(async () => { root = create(React.createElement(ChatTimeline, { ...defaults })); show(); });
  const input = () => root.root.findByProps({accessibilityLabel:'Message text'});
  return { root, input, get text() { return text; }, get sends() { return sends; },
    rows: () => root.root.findAll(node => node.type === 'Pressable' && /^mention-/.test(node.props.testID ?? '')),
    async focus() { await act(async()=>input().props.onFocus()); },
    async edit(value, caret=value.length, end=caret) { await act(async()=>input().props.onChangeText(value)); await act(async()=>input().props.onSelectionChange({nativeEvent:{selection:{start:caret,end}}})); },
    async update(extra) { props={...props,...extra}; await act(async()=>show()); },
    async close() { await act(async()=>root.unmount()); },
  };
}

test('members: iOS compact list above composer, server order/ranking, tap insertion and native caret', async () => {
  let loads=0;
  const h=await mentionComposer({loadMentionMembers:async()=>{loads++;return mentionMembers;}});
  try {
    assert.equal(loads,1,'fetch when the Thread opens, not when @ is typed');
    await h.focus();await h.edit('@');
    assert.equal(h.rows().length,8);
    assert.deepEqual(h.rows().slice(0,4).map(row=>row.props.accessibilityLabel),['Sir James, @other','James Bond, @atualu','小梅','James Bond']);
    const menu=h.root.root.findByProps({testID:'mention-menu'});
    assert.equal(menu.props.keyboardShouldPersistTaps,'always');assert.equal(menu.props.style.backgroundColor,'#fff');assert.equal(menu.props.style.maxHeight,232);
    const dock=h.root.root.findByProps({testID:'composer-dock'});
    const order=dock.findAll(node=>['mention-menu','composer-card'].includes(node.props.testID)).map(node=>node.props.testID);
    assert.deepEqual([...new Set(order)],['mention-menu','composer-card']);
    await h.edit('#41 @JAM tail',8);
    assert.deepEqual(h.rows().map(row=>row.props.accessibilityLabel),['James Bond, @atualu','James Bond','Sir James, @other']);
    await act(async()=>h.rows()[0].props.onPress());
    assert.equal(h.text,'#41 @atualu  tail');assert.deepEqual(h.input().props.selection,{start:12,end:12});
    assert.equal(h.rows().length,0);assert.equal(h.sends,0);
    // An in-flight native event with the old caret must not cancel the insertion caret.
    await act(async()=>h.input().props.onSelectionChange({nativeEvent:{selection:{start:8,end:8}}}));
    assert.deepEqual(h.input().props.selection,{start:12,end:12});
    // Native confirms the inserted caret; subsequent selection is not forced.
    await act(async()=>h.input().props.onSelectionChange({nativeEvent:{selection:{start:12,end:12}}}));
    assert.equal(h.input().props.selection,undefined);
    await h.edit('@小');await act(async()=>h.rows()[0].props.onPress());assert.equal(h.text,'@小梅 ');
    await h.edit('@James B');await act(async()=>h.rows()[1].props.onPress());assert.equal(h.text,'@789 ');
    assert.equal(loads,1);assert.equal(h.sends,0);
  } finally {await h.close();}
});

test('members: caret/boundary, spaces, newline, selection, blur and hidden page close the mobile menu', async () => {
  const h=await mentionComposer({loadMentionMembers:async()=>mentionMembers});
  try {
    await h.focus();
    for(const text of ['mail@Ja','(@Ja','@James nope','@James\n']){await h.edit(text);assert.equal(h.rows().length,0,text);}
    await h.edit('@James B');assert.equal(h.rows().length,2);
    await h.edit('@Ja',3,1);assert.equal(h.rows().length,0);
    await h.edit('@');await act(async()=>h.input().props.onBlur());assert.equal(h.rows().length,0);
    await h.focus();assert.equal(h.rows().length,8);
    await h.update({active:false});assert.equal(h.rows().length,0);
    await h.update({active:true});assert.equal(h.rows().length,8);
    await h.update({loadMentionMembers:undefined});assert.equal(h.rows().length,0,'capability/binding gate removes the list at once');
    assert.equal(h.sends,0);
  } finally {await h.close();}
});

test('members: mobile refreshes at five minutes, failures/empty lists stay silent, old pages cannot publish late data', async () => {
  const originalSet=globalThis.setTimeout,originalClear=globalThis.clearTimeout,timers=new Map();let next=0,loads=0,fail=false,empty=false;
  globalThis.setTimeout=(fn,ms,...args)=>ms===300000?(timers.set(++next,fn),-next):originalSet(fn,ms,...args);
  globalThis.clearTimeout=id=>id<0?timers.delete(-id):originalClear(id);
  const load=async()=>{loads++;if(fail)throw Error('private diagnostic');return empty?[]:mentionMembers;};
  const h=await mentionComposer({loadMentionMembers:load});
  const fire=async()=>{const jobs=[...timers.values()];timers.clear();await act(async()=>{jobs.forEach(fn=>fn());});};
  try {
    await h.focus();await h.edit('@');assert.equal(h.rows().length,8);assert.equal(loads,1);assert.equal(timers.size,1);
    fail=true;await fire();assert.equal(loads,2);assert.equal(h.rows().length,0);assert.ok(!labels(h.root).some(x=>/diagnostic|failed|loading/i.test(x)));
    fail=false;empty=true;await fire();assert.equal(h.rows().length,0);
    empty=false;await fire();assert.equal(h.rows().length,8);
    let resolve;
    await h.update({threadId:'old',loadMentionMembers:()=>new Promise(r=>{resolve=r;})});assert.equal(h.rows().length,0);
    await h.update({threadId:'new',loadMentionMembers:async()=>[]});
    await act(async()=>resolve(mentionMembers));assert.equal(h.rows().length,0,'old response cannot fill new Thread');
    await h.update({active:false});assert.equal(timers.size,0,'hidden page stops refresh');
  } finally {await h.close();globalThis.setTimeout=originalSet;globalThis.clearTimeout=originalClear;}
  assert.equal(timers.size,0);
});
