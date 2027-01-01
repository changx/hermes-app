import { HermesClient, HttpError, ProtocolError, TimeoutError, isRetryableError, type Options, type Socket, type Receipt, type Interaction, type VaultPrompt, type VaultPromptAnswer, type Channel, type ChannelPatch, type Message, type Thread, type ThreadModelChoice, type LocalFile, type ChunkReader, type TransferProgress, type ThumbnailEdge } from './index';
import { parseCatalogue, parseCatalogueThreads, parseLiveFrame, parseResultRead, watchCommand, LiveProtocolError, type LiveFrame } from './liveProtocol';
import { parseLabelMetadata, validateLabels, labelTimestamp, type LabelDetail } from './sessionLabels';
import type { OpenTimingObserver, OpenTimingEvent, OpenRequestKind } from './openTiming';

const wait=(ms:number,signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(signal.aborted){reject(new Error('aborted'));return}
  const finish=()=>{signal.removeEventListener('abort',abort);resolve()};
  const timer=setTimeout(finish,ms),abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(new Error('aborted'))};
  signal.addEventListener('abort',abort,{once:true});
});
const combine=(scope:AbortSignal|undefined,parent:AbortSignal|undefined)=>{
  const controller=new AbortController(),abort=()=>controller.abort();
  for(const signal of [scope,parent]){signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort()}
  return {signal:controller.signal,done:()=>{scope?.removeEventListener('abort',abort);parent?.removeEventListener('abort',abort)}};
};

/** Lightweight account directory + one opened conversation. No history database,
 * event replay, message unread counts, background body cache or business polling. */
export class LiveSessionClient extends HermesClient {
  private readonly liveOptions:Options;
  private readonly owner?:LiveSessionClient;
  private failLive:((error:unknown)=>void)|undefined;
  private liveController:AbortController|null=null;
  private liveSocket:Socket|null=null;
  private attempt:AbortController|null=null;
  private scope=new AbortController();
  private wanted:string|null=null;
  private watchId='0';
  private watchNumber=0;
  private watchReady=false;
  private hello=false;
  private directoryDirty=false;
  private directoryJob:Promise<void>|null=null;
  private contentDirty=false;
  /** The next content read must be the whole history (open, reconnect, unnamed change, turn end). */
  private contentFull=true;
  /** History rows named by `conversation_changed` frames since the last read. */
  private readonly contentRefs=new Set<number>();
  private contentJob:Promise<void>|null=null;
  private opened:{id:string;resolve:()=>void;reject:(error:Error)=>void;promise:Promise<void>;contentReady?:()=>void}|null=null;
  private directoryReady=false;
  private labelSaves = new Set<string>();
  private older:string|null=null;
  private anchor:number|undefined;
  private newer:string|null=null;
  private initialHistoryComplete=false;
  private fullHistoryLoaded=false;
  private fullHistoryJob:Promise<void>|null=null;

  get currentNewerCursor():string|null{return this.newer}
  private conversationKey:object={};
  private connectionSuspended=false;
  private retryAt:number|null=null;
  get nextRetryAt():number|null{return this.owner?.nextRetryAt??this.retryAt}
  private scheduleRetry(value:number|null):void{
    if(this.retryAt===value)return;
    this.retryAt=value;this.liveOptions.onRetryScheduled?.(value);
  }
  private publishedMessages:readonly Message[]=[];
  private openTiming:OpenTimingObserver|undefined;
  private timingSequence=0;
  private observe(event:OpenTimingEvent, observer:OpenTimingObserver|null|undefined=this.openTiming):void{
    // Diagnostics must never change transport, approval or ownership behavior.
    try{observer?.(event)}catch{}
  }
  protected override async call(...args:Parameters<HermesClient['call']>):Promise<Record<string,unknown>>{
    const observer=this.openTiming;
    if(!observer)return super.call(...args);
    const path=args[1];
    const kind:OpenRequestKind|undefined=path==='/v1/capabilities'?'capabilities':path.startsWith('/v1/catalogue?')?'catalogue':this.wanted&&path.startsWith('/v1/threads/'+encodeURIComponent(this.wanted)+'/messages')?'history':this.wanted&&path==='/v1/threads/'+encodeURIComponent(this.wanted)+'/live-state'?'state':undefined;
    if(!kind)return super.call(...args);
    const sequence=++this.timingSequence;
    this.observe({request:kind,edge:'start',sequence},observer);
    try{return await super.call(...args)}finally{this.observe({request:kind,edge:'end',sequence},observer)}
  }
  private minimalChannels=new WeakSet<object>();
  private minimalThreads=new WeakSet<object>();
  get currentOlderCursor():string|null{return this.older}
  get currentThreadId():string|null{return this.wanted}
  get currentConversationKey():object{return this.conversationKey}
  get isCatalogueReady():boolean{return this.owner?.isCatalogueReady??this.directoryReady}
  isThreadAvailable(id:string):boolean{const t=this.threads.get(id);return Boolean(t&&!t.archived&&this.channels.has(t.project_id))}

  constructor(options:Options, owner?:LiveSessionClient){
    let self:LiveSessionClient|undefined;
    super({...options,onChange:()=>{self?.prune();self?.notifySubscribers();options.onChange?.()}},owner);
    this.liveOptions=options;this.owner=owner;self=this;
  }
  // Changes of this client only: a page's own content, or an account's directory and
  // connection. A page view subscribes to its page and its account, not to every page.
  private subscribers=new Set<()=>void>();
  private changeCount=0;
  /** Increases on every change of this client; a render can compare it later. */
  get changeVersion():number{return this.changeCount}
  subscribe(listener:()=>void):()=>void{this.subscribers.add(listener);return()=>{this.subscribers.delete(listener)}}
  private notifySubscribers():void{
    this.changeCount++;
    for(const listener of [...this.subscribers]){try{listener()}catch{}}
  }
  private prune():void{
    this.retainContent(this.wanted);
    // The one opened scene keeps unchanged row/resource identities through a
    // fresh read, so reconnection alone cannot reload its mounted media parser.
    if(this.wanted){
      const rows=this.messages.get(this.wanted);
      if(rows&&rows!==this.publishedMessages){const previous=new Map(this.publishedMessages.map(m=>[m.ref_seq,m]));let altered=false;
        const stable=rows.map(row=>{const old=previous.get(row.ref_seq);if(!old)return row;
          if(old===row)return old;
          if(JSON.stringify(old)===JSON.stringify(row)){altered||=old!==row;return old}
          const tools=JSON.stringify(old.tool_calls)===JSON.stringify(row.tool_calls)?old.tool_calls:row.tool_calls;
          const attachments=JSON.stringify(old.attachments)===JSON.stringify(row.attachments)?old.attachments:row.attachments;
          const files=JSON.stringify(old.files)===JSON.stringify(row.files)?old.files:row.files;
          const actions=JSON.stringify(old.actions)===JSON.stringify(row.actions)?old.actions:row.actions;
          if(tools!==row.tool_calls||attachments!==row.attachments||files!==row.files||actions!==row.actions){altered=true;return {...row,tool_calls:tools,attachments,files,actions}}
          return row;
        });
        if(stable.length===this.publishedMessages.length&&stable.every((row,index)=>row===this.publishedMessages[index]))
          this.messages.set(this.wanted,this.publishedMessages as Message[]);
        else if(altered)this.messages.set(this.wanted,stable);
        this.publishedMessages=this.messages.get(this.wanted)!;
      }
    }else this.publishedMessages=[];
    // Direct CRUD responses must not leave descriptions/core session metadata
    // resident in the outer directory. Editors read their own temporary detail.
    if(this.owner)return;
    for(const [id,c]of this.channels)if(!this.minimalChannels.has(c)){
      const minimal={id,name:c.name};this.minimalChannels.add(minimal);this.channels.set(id,minimal);
    }
    for(const [id,t]of this.threads)if(!this.minimalThreads.has(t)){
      const minimal={id,project_id:t.project_id,title:t.title,...(t.title_alphabet===undefined?{}:{title_alphabet:t.title_alphabet}),archived:t.archived,...(t.last_message_at===undefined?{}:{last_message_at:t.last_message_at}),running:Boolean(t.running),markers:t.markers??[],markers_updated_at:t.markers_updated_at??0,...(t.origin===undefined?{}:{origin:t.origin}),...(t.participated===undefined?{}:{participated:t.participated}),...(t.side_of===undefined?{}:{side_of:t.side_of}),...(t.external===undefined?{}:{external:t.external}),...(t.completed_unread===undefined?{}:{completed_unread:t.completed_unread,result_version:t.result_version,result_ref:t.result_ref})};
      this.minimalThreads.add(minimal);this.threads.set(id,minimal);
    }
  }
  private sendWatch():void{
    if(this.owner){
      if(this.owner.hello&&this.owner.liveSocket?.send&&this.wanted){
        this.watchReady=false;this.owner.liveSocket.send(watchCommand(this.wanted,this.watchId,'add'));
      }
      return;
    }
    if(!this.hello||!this.liveSocket?.send)return;
    this.watchReady=false;this.liveSocket.send(watchCommand(this.wanted,this.watchId));
  }
  openConversation(id:string, targetRef?:number, timing?:OpenTimingObserver, contentReady?:()=>void):Promise<void>{
    if(targetRef!==undefined&&(!Number.isSafeInteger(targetRef)||targetRef<=0))return Promise.reject(new ProtocolError('Invalid target reference'));
    if(this.wanted===id&&this.opened&&this.anchor===targetRef){
      if(contentReady){if(this.initialHistoryComplete)contentReady();else this.opened.contentReady=contentReady;}
      return this.opened.promise;
    }
    this.closeConversation();this.wanted=id;this.anchor=targetRef;this.watchId=String(++this.watchNumber);
    this.openTiming=timing;this.observe({stage:'open-start'});
    let resolve!:()=>void,reject!:(error:Error)=>void;
    const promise=new Promise<void>((yes,no)=>{resolve=yes;reject=no});
    // A cancelled view may have no remaining observer; keep cancellation from
    // becoming an unhandled rejection, while returning the original promise.
    void promise.catch(()=>{});
    this.opened={id,resolve,reject,promise,contentReady};
    if(this.owner&&this.owner.hello){this.sharedConnected();}
    else{this.sendWatch();if(!this.liveController&&!this.connectionSuspended)void this.connect();}
    // A Thread this client just created has no history: show the page now. The
    // normal watch acknowledgement and history read still follow and reconcile.
    if(targetRef===undefined&&(this.owner??this).freshThreads.delete(id)){
      this.initialHistoryComplete=true;const opened=this.opened;
      queueMicrotask(()=>{if(this.opened!==opened||this.wanted!==id)return;const ready=opened.contentReady;opened.contentReady=undefined;ready?.()});
    }
    this.changed();return promise;
  }
  /** Threads created by this client and not opened yet (owner only). */
  private readonly freshThreads=new Set<string>();
  override async createThread(channelId:string,title:string,clientThreadId?:string,model?:ThreadModelChoice,confirmModel=false,options:{automationEditor?:boolean}={}):Promise<Thread>{
    const known=clientThreadId!==undefined&&this.threads.has(clientThreadId);
    const thread=await super.createThread(channelId,title,clientThreadId,model,confirmModel,options);
    if(clientThreadId!==undefined&&!known)(this.owner??this).freshThreads.add(thread.id);
    return thread;
  }
  closeConversation():void{
    if(this.owner?.hello&&this.wanted)this.owner.liveSocket?.send?.(watchCommand(this.wanted,this.watchId,'remove'));
    this.observe({stage:'cancelled'});this.openTiming=undefined;
    this.conversationKey={};
    this.scope.abort();this.scope=new AbortController();this.wanted=null;
    this.watchId=String(++this.watchNumber);this.watchReady=false;this.contentDirty=false;this.contentJob=null;this.contentFull=true;this.contentRefs.clear();
    this.opened?.reject(new Error('aborted'));this.opened=null;this.older=null;this.newer=null;this.anchor=undefined;this.initialHistoryComplete=false;this.fullHistoryLoaded=false;this.fullHistoryJob=null;this.releaseContent();this.sendWatch();this.changed();
  }
  async connect():Promise<void>{
    this.connectionSuspended=false;
    if(this.owner){await this.owner.connect();if(this.owner.hello&&this.attempt!==this.owner.attempt)this.sharedConnected();return;}
    if(this.liveController)return;
    const controller=new AbortController();this.liveController=controller;
    this.state('connecting');void this.runLive(controller);
  }
  /** Pause transport, not the current reading scene. Reconnect reconciles the
   * same loaded window only after the new watch acknowledgement. */
  suspendConnection():void{
    this.scheduleRetry(null);
    this.connectionSuspended=true;
    if(this.owner){
      this.scope.abort();this.scope=new AbortController();this.attempt=null;this.hello=false;this.watchReady=false;
      this.contentJob=null;this.fullHistoryJob=null;this.state('suspended');this.changed();return;
    }
    this.liveController?.abort();this.liveController=null;this.attempt?.abort();this.attempt=null;
    this.scope.abort();this.scope=new AbortController();this.liveSocket?.close();this.liveSocket=null;this.hello=false;this.watchReady=false;
    this.directoryJob=null;this.contentJob=null;this.fullHistoryJob=null;this.state('suspended');this.changed();
  }
  override close():void{
    if(this.owner)this.closeConversation();
    this.observe({stage:'cancelled'});this.openTiming=undefined;
    this.suspendConnection();this.opened?.reject(new Error('aborted'));this.opened=null;this.publishedMessages=[];this.releaseContent();super.close();this.changed();
  }
  async retryNow():Promise<void>{this.suspendConnection();await this.connect()}
  private livenessIdle=false;
  private livenessChanged:(()=>void)|null=null;
  private probeLiveness:(()=>void)|null=null;
  private retryWake:(()=>void)|null=null;
  get isLivenessIdle():boolean{return this.owner?.isLivenessIdle??this.livenessIdle}
  /** Idle uses `idleLivenessMs` between pings; leaving idle brings the next ping forward. */
  setLivenessIdle(idle:boolean):void{
    if(this.owner){this.owner.setLivenessIdle(idle);return}
    if(this.livenessIdle===idle)return;
    this.livenessIdle=idle;this.livenessChanged?.();
  }
  /** A device network change: end an ordinary backoff wait now, or check an
   * open socket at once. A server Retry-After wait is never shortened. */
  networkChanged():void{
    if(this.owner){this.owner.networkChanged();return}
    if(this.retryWake)this.retryWake();
    else this.probeLiveness?.();
  }
  async snapshot(signal?:AbortSignal):Promise<void>{await (this.owner??this).refreshDirectory(signal)}
  /** UI calls only after this exact result has been displayed in the foreground. */
  async markResultRead(id:string,version:number,ref:number):Promise<void>{
    if(id!==this.wanted||!this.watchReady||this.connectionState!=='online')return;
    const thread=this.threads.get(id);
    if(!thread?.completed_unread||thread.result_version!==version||thread.result_ref!==ref||!this.messages.get(id)?.some(m=>m.ref_seq===ref&&m.role==='assistant'))return;
    const linked=combine(this.scope.signal,this.attempt?.signal),directory=this.owner??this;
    try{
      // The response is the server's committed result state: one round trip clears
      // the marker. The commit's directory_changed then rereads the row everywhere.
      const result=parseResultRead(await this.call('POST','/v1/threads/'+encodeURIComponent(id)+'/result-read',{result_version:version},linked.signal),id);
      if(linked.signal.aborted)return;
      // A row read already in flight may predate this commit; it must not restore the marker.
      directory.threadReads.set(id,++directory.threadReadNumber);
      const current=this.threads.get(id);
      // A row that already shows a newer result keeps it.
      if(!current||result.result_version<(current.result_version??0))return;
      directory.batchChanges(()=>{this.threads.set(id,{...current,...result});directory.directoryAdopted('thread:'+id);directory.changed()});
    }catch(error){throw error instanceof LiveProtocolError?new ProtocolError('result acknowledgement identity mismatch'):error}
    finally{linked.done()}
  }
  /** Newest row read per Thread; an older read's response is dropped (owner only). */
  private readonly threadReads=new Map<string,number>();
  private threadReadNumber=0;
  /** Reads only the named Thread rows after a directory_changed that names them. */
  private async refreshThreads(ids:string[],signal:AbortSignal):Promise<void>{
    const owner=this.liveController,ticket=++this.threadReadNumber;
    for(const id of ids)this.threadReads.set(id,ticket);
    const body=parseCatalogueThreads(await this.call('GET','/v1/catalogue/threads?'+ids.map(id=>'id='+encodeURIComponent(id)).join('&'),undefined,signal),ids);
    if(signal.aborted||owner!==this.liveController)throw new Error('aborted');
    // A row in a Channel this client does not know means its Channel list is stale.
    if(body.items.some(item=>!this.channels.has(item.project_id))){await this.refreshDirectory(signal);return}
    this.batchChanges(()=>{
      const current=(id:string)=>{if(this.threadReads.get(id)!==ticket)return false;this.threadReads.delete(id);this.directoryAdopted('thread:'+id);return true};
      for(const item of body.items)if(current(item.id))this.threads.set(item.id,item);
      for(const id of body.missing)if(current(id))this.threads.delete(id);
      if(this.wanted&&!this.isThreadAvailable(this.wanted))this.closeConversation();
      this.changed();
    });
  }
  private directoryChangeFrame(frame:Extract<LiveFrame,{type:'directory_changed'}>,signal:AbortSignal,failure:(error:unknown)=>void):void{
    if(!frame.thread_ids||!this.supportsCatalogueThreads||!this.directoryReady){void this.refreshDirectory(signal).catch(failure);return}
    // Any failure of the row read falls back to the full catalogue walk.
    void this.refreshThreads(frame.thread_ids,signal).catch(error=>{
      if(signal.aborted||error instanceof Error&&error.message==='aborted')return;
      void this.refreshDirectory(signal).catch(failure);
    });
  }


  /** A matching durable ACK is sufficient to retire the local sending queue.
   * Keep an accepted echo only while this exact conversation is open or opening:
   * a new Thread's first send can be acknowledged before its watch, and the
   * outbox copy is gone then. History merges by ref_seq, so the server row
   * replaces this echo when it arrives. */
  rememberAcceptedInput(threadId:string,clientId:string,text:string,attachments:import('./index').Attachment[],createdAt:number|undefined,receipt:Receipt):void{
    if(receipt.thread_id!==threadId||receipt.client_message_id!==clientId||receipt.durable!==true||!Number.isSafeInteger(receipt.ref_seq)||receipt.ref_seq!<=0)throw new ProtocolError('accepted input identity mismatch');
    if(this.wanted!==threadId)return;
    const rows=this.messages.get(threadId)||[];
    if(!rows.some(row=>row.client_message_id===clientId)){
      this.messages.set(threadId,[...rows,{id:'receipt:'+receipt.id,ref_seq:receipt.ref_seq!,role:'user',text,client_message_id:clientId,receipt_id:receipt.id,attachments,...(createdAt===undefined?{}:{created_at:createdAt})}].sort((a,b)=>a.ref_seq-b.ref_seq));
    }
    this.storeReceipt(receipt,false);this.changed();
  }
  // Mutations (create/update/archive/delete of Channels and Threads) update the
  // directory from their confirmed response in HermesClient and do not await a
  // catalogue walk: the server's directory_changed push refreshes it in the background.
  private directoryMark=0;
  private readonly directoryMarks=new Map<string,number>();
  /** Rows set from a confirmed response after a catalogue walk began win over that walk. */
  protected override directoryAdopted(key:string):void{const d=this.owner??this;d.directoryMarks.set(key,++d.directoryMark)}

  async getChannelInfo(id:string,signal?:AbortSignal):Promise<Channel>{
    const body=await this.call('GET','/v1/channels/'+encodeURIComponent(id),undefined,signal),raw=body.channel as Record<string,unknown>;
    if(!raw||raw.id!==id||typeof raw.name!=='string'||raw.description!==undefined&&typeof raw.description!=='string')throw new ProtocolError('channel identity mismatch');
    if(raw.bound_primary_path!==undefined&&raw.bound_primary_path!==null&&typeof raw.bound_primary_path!=='string')throw new ProtocolError('invalid channel primary path');
    // Primary-path saves confirm by this readback, so the bound folder must pass through.
    return {id,name:raw.name,...(typeof raw.description==='string'?{description:raw.description}:{}),...(raw.bound_primary_path!==undefined?{bound_primary_path:raw.bound_primary_path as string|null}:{})};
  }
  private labelTarget(id: string): string {
    if (!this.supportsSessionLabels || this.connectionState !== 'online' || !this.isThreadAvailable(id)) throw new ProtocolError('Labels are unavailable');
    return this.threads.get(id)!.project_id;
  }
  private parseLabelDetail(raw: Record<string, unknown>, id: string, channel: string): LabelDetail {
    if (raw.thread_id !== id || raw.project_id !== channel) throw new ProtocolError('Label target mismatch');
    try { return { thread_id: id, project_id: channel, ...parseLabelMetadata(raw) }; }
    catch { throw new ProtocolError('Invalid labels'); }
  }
  async getThreadLabels(id: string, signal?: AbortSignal): Promise<LabelDetail> {
    const channel = this.labelTarget(id);
    return this.parseLabelDetail(await this.call('GET', '/v1/threads/' + encodeURIComponent(id) + '/labels', undefined, signal), id, channel);
  }
  async saveThreadLabels(id: string, markers: string[], timestamp: number, signal?: AbortSignal): Promise<LabelDetail> {
    const channel = this.labelTarget(id), labels = validateLabels(markers), time = labelTimestamp(timestamp);
    if (this.labelSaves.has(id)) throw new ProtocolError('Label save is already in progress');
    this.labelSaves.add(id);
    const linked = combine(signal, this.attempt?.signal), owner = this.liveController;
    try {
      const path = '/v1/threads/' + encodeURIComponent(id) + '/labels';
      // The PUT response is the server's committed state (the saved array, or the
      // newer current one for a stale/equal save), never the proposed array.
      // One round trip confirms the save; the committed save's directory_changed
      // refreshes the full catalogue in the background.
      const saved = this.parseLabelDetail(await this.call('PUT', path, { markers: labels, markers_updated_at: time }, linked.signal), id, channel);
      const current = this.threads.get(id);
      if (owner !== this.liveController || linked.signal.aborted || !current || !this.isThreadAvailable(id) || current.project_id !== channel) throw new ProtocolError('Label save not confirmed');
      // A catalogue page that already carries newer labels wins over this response.
      if (saved.markers_updated_at >= (current.markers_updated_at ?? 0)) {
        const directory = this.owner ?? this;
        directory.batchChanges(() => { this.threads.set(id, { ...current, markers: [...saved.markers], markers_updated_at: saved.markers_updated_at }); directory.directoryAdopted('thread:' + id); directory.changed(); });
      }
      const shown = this.threads.get(id)!;
      return { thread_id: id, project_id: channel, markers: [...(shown.markers ?? [])], markers_updated_at: shown.markers_updated_at ?? 0 };
    } finally { this.labelSaves.delete(id); linked.done(); }
  }
  private async refreshDirectory(signal?:AbortSignal):Promise<void>{
    this.directoryDirty=true;
    if(this.directoryJob)return this.directoryJob;
    const owner=this.liveController;
    const job=(async()=>{
      while(this.directoryDirty&&!signal?.aborted){
        this.directoryDirty=false;
        // Rows confirmed after this mark may be missing or older in this walk's pages.
        const startMark=this.directoryMark;
        const channels:Channel[]=[],threads:Array<ReturnType<typeof parseCatalogue>['items'][number]>=[];
        const seen=new Set<string>();let after:string|null=null;
        do{
          const limit=this.cataloguePageLimit;
          const page=parseCatalogue(await this.call('GET','/v1/catalogue?limit='+limit+(after?'&after='+encodeURIComponent(after):''),undefined,signal),limit);
          for(const item of page.items){const key=item.kind+':'+item.value.id;if(seen.has(key))throw new ProtocolError('duplicate directory identity');seen.add(key);if(item.kind==='channel')channels.push(item.value);else threads.push(item)}
          after=page.next_after;if(after&&seen.has('page:'+after))throw new ProtocolError('directory pagination did not finish');if(after)seen.add('page:'+after);
        }while(after);
        if(signal?.aborted||owner!==this.liveController)throw new Error('aborted');
        this.batchChanges(()=>{
          const newer=[...this.directoryMarks].filter(([,mark])=>mark>startMark).map(([key])=>key);
          const localChannels=new Map(this.channels),localThreads=new Map(this.threads);
          for(const [key,mark] of this.directoryMarks)if(mark<=startMark)this.directoryMarks.delete(key);
          this.channels.clear();for(const c of channels)this.channels.set(c.id,c);
          for(const key of newer)if(key.startsWith('channel:')){const id=key.slice(8),c=localChannels.get(id);if(c)this.channels.set(id,c);else this.channels.delete(id)}
          this.threads.clear();for(const item of threads)if(item.kind==='session'&&this.channels.has(item.value.project_id)){
            const t=item.value;this.threads.set(t.id,t);
          }
          for(const key of newer)if(key.startsWith('thread:')){const id=key.slice(7),t=localThreads.get(id);if(t&&this.channels.has(t.project_id))this.threads.set(id,t);else this.threads.delete(id)}
          this.directoryReady=true;
          if(this.wanted&&!this.isThreadAvailable(this.wanted))this.closeConversation();
          this.changed();
        });
      }
    })();this.directoryJob=job;
    try{await job}finally{if(this.directoryJob===job)this.directoryJob=null}
  }
  /** Page transport belongs to the account; page content/abort scope stays local. */
  sharedConnected():void{
    if(!this.owner?.hello)return;
    this.connectionSuspended=false;this.attempt=this.owner.attempt;this.hello=true;
    this.adoptCapabilities(this.owner);this.state(this.owner.connectionState);
    this.watchId=String(++this.owner.watchNumber);this.sendWatch();
  }
  sharedState(value:Parameters<LiveSessionClient['state']>[0]):void{if(!this.connectionSuspended||value==='blocked')this.state(value);}
  protected connectionReady(_frame:Extract<LiveFrame,{type:'hello'}>):void{this.sendWatch();}
  failOpening(error:Error):void{
    this.opened?.reject(error);
    if(this.anchor!==undefined&&!(error instanceof HttpError&&(error.status===401||error.status===403)))this.opened=null;
  }
  private contentFailure(error:unknown, watchId:string):void{
    if(watchId!==this.watchId||this.connectionSuspended)return;
    const value=error instanceof Error?error:new Error('Content refresh failed');
    if(value.message==='aborted')return;
    if(this.owner&&!isRetryableError(value)&&!(value instanceof HttpError&&(value.status===401||value.status===403))){
      this.failOpening(value);this.opened=null;
      if(this.owner.hello&&this.wanted)this.owner.liveSocket?.send?.(watchCommand(this.wanted,this.watchId,'remove'));
      this.suspendConnection();this.liveOptions.onError?.(value);return;
    }
    (this.owner??this).failLive?.(value);
  }
  receiveScopedFrame(frame:Extract<LiveFrame,{type:'watching'|'conversation_changed'|'unavailable'}>):void{
    if(frame.request_id!==this.watchId||frame.thread_id!==this.wanted)return;
    if(frame.type==='unavailable'){
      this.opened?.reject(new HttpError(404));this.closeConversation();
      void this.snapshot(this.attempt?.signal).catch(error=>(this.owner??this).failLive?.(error));
    }else{
      if(frame.type==='watching'){this.watchReady=true;this.contentFull=true;this.observe({stage:'watch-ready'});}
      else if(frame.refs&&this.supportsChangedRefs)for(const ref of frame.refs)this.contentRefs.add(ref);
      else this.contentFull=true;
      void this.refreshContent().catch(error=>this.contentFailure(error,frame.request_id));
    }
  }
  protected scopedFrame(frame:Extract<LiveFrame,{type:'watching'|'conversation_changed'|'unavailable'}>):void{this.receiveScopedFrame(frame);}
  /** Reads the whole history once. Core edits of existing rows publish no named change,
   * so a stopped turn reconciles the open conversation. */
  reconcileContent():void{
    if(!this.wanted||!this.watchReady)return;
    this.contentFull=true;
    void this.refreshContent().catch(error=>this.contentFailure(error,this.watchId));
  }
  protected sessionStateChanged(threadId:string,running:boolean):void{if(!running&&threadId===this.wanted)this.reconcileContent();}
  private async refreshContent():Promise<void>{
    const id=this.wanted,watchId=this.watchId;
    if(!id||!this.watchReady||!this.attempt)return;
    this.contentDirty=true;if(this.contentJob)return this.contentJob;
    const scope=this.scope,attempt=this.attempt,linked=combine(scope.signal,attempt.signal),timing=this.openTiming??null;
    const job=(async()=>{
      while(this.contentDirty&&!linked.signal.aborted&&this.wanted===id&&this.watchId===watchId){
        this.contentDirty=false;
        const initial=!this.initialHistoryComplete;
        // Named rows only after a complete history is loaded; anything else reads it whole.
        const full=initial||this.contentFull||!this.fullHistoryLoaded||!this.supportsChangedRefs;
        const refs=full?[]:[...this.contentRefs];
        this.contentFull=false;this.contentRefs.clear();
        const history=(async()=>{
        if(!full){
          if(!refs.length)return;
          try{await super.historyRefs(id,refs,linked.signal);return}
          catch(error){if(linked.signal.aborted)throw error}  // fall back to the whole history
        }
        if(initial)this.observe({stage:'history-start'},timing);
        const page=await super.history(id,undefined,100,linked.signal,undefined,undefined,undefined,true);
        if(linked.signal.aborted||this.wanted!==id||this.watchId!==watchId)return;
        if(initial&&this.anchor!==undefined&&!page.messages.some(row=>row.ref_seq===this.anchor))throw new HttpError(404);
        this.fullHistoryLoaded=true;this.older=null;this.newer=null;
        if(initial)this.observe({stage:'history-ready',rows:this.messages.get(id)?.length??0},timing);
        if(initial&&!linked.signal.aborted&&this.wanted===id&&this.watchId===watchId){
          this.initialHistoryComplete=true;
          const ready=this.opened?.contentReady;if(this.opened)this.opened.contentReady=undefined;ready?.();
        }
        })();
        this.observe({stage:'state-start'},timing);
        const status=this.call('GET','/v1/threads/'+encodeURIComponent(id)+'/live-state',undefined,linked.signal).then(body=>{
        if(linked.signal.aborted||this.wanted!==id||this.watchId!==watchId)return;
        const state=this.decodeScopedState(body,id);
        this.batchChanges(()=>{
          for(const r of state.receipts)this.storeReceipt(r,false);
          this.interactions.clear();for(const i of state.interactions)if(i.state==='pending')this.interactions.set(i.id,i);
          this.vaultPrompts.clear();for(const p of state.vaultPrompts)this.vaultPrompts.set(p.id,p);
          this.changed();
        });
        this.observe({stage:'state-ready'},timing);
        });
        await Promise.all([history,status]);
        if(linked.signal.aborted||this.wanted!==id||this.watchId!==watchId)return;
        this.observe({stage:'open-ready'},timing);this.openTiming=undefined;this.opened?.resolve();
      }
    })();this.contentJob=job;
    try{await job}finally{linked.done();if(this.contentJob===job){this.contentJob=null;if(this.contentDirty&&!linked.signal.aborted&&this.wanted===id&&this.watchId===watchId)await this.refreshContent()}}
  }
  private scoped(signal:AbortSignal|undefined,id:string){return combine(id===this.wanted?this.scope.signal:undefined,signal)}
  /** One explicit history gesture reads one complete server snapshot. */
  async loadFullHistory(id:string,signal?:AbortSignal):Promise<void>{
    if(id!==this.wanted||!this.watchReady||!this.attempt)throw new ProtocolError('Conversation is not open');
    if(this.fullHistoryLoaded)return;
    if(this.fullHistoryJob)return this.fullHistoryJob;
    const watch=this.watchId,transport=combine(this.scope.signal,this.attempt.signal),linked=combine(transport.signal,signal);

    const job=(async()=>{
      await super.history(id,undefined,100,linked.signal,undefined,undefined,undefined,true);
      if(linked.signal.aborted||id!==this.wanted||watch!==this.watchId)throw new Error('aborted');
      this.fullHistoryLoaded=true;this.older=null;this.newer=null;this.changed();
    })();this.fullHistoryJob=job;
    try{await job}finally{linked.done();transport.done();if(this.fullHistoryJob===job)this.fullHistoryJob=null}
  }
  async loadNewer(id:string):Promise<void>{
    if(id!==this.wanted||!this.watchReady||this.anchor===undefined||!this.newer)throw new ProtocolError('Target conversation is not open');
    const cursor=this.newer,watch=this.watchId,s=this.scoped(undefined,id);
    try{const page=await super.history(id,cursor,30,s.signal);if(id===this.wanted&&watch===this.watchId)this.newer=page.next_cursor;this.changed()}finally{s.done()}
  }
  override async history(id:string,after?:string,limit=50,signal?:AbortSignal,afterRef?:number,ref?:number){if((id!==this.wanted&&(ref===undefined||limit!==1))||(id===this.wanted&&!this.watchReady&&ref===undefined))throw new ProtocolError('Conversation is not open');const s=this.scoped(signal,id);try{const page=await super.history(id,after,limit,s.signal,afterRef,ref);if(id!==this.wanted&&page.messages.some(m=>m.role!=='user'||!m.client_message_id||!m.receipt_id))throw new ProtocolError('Expected accepted input proof');return page}finally{s.done();this.prune()}}
  override async historyWindow(id:string,before?:string,limit=30,signal?:AbortSignal){if(id!==this.wanted||!this.watchReady)throw new ProtocolError('Conversation is not open');const s=this.scoped(signal,id);try{return await super.historyWindow(id,before,limit,s.signal)}finally{s.done();this.prune()}}
  override async historyTail(id:string,signal?:AbortSignal){if(id!==this.wanted||!this.watchReady)throw new ProtocolError('Conversation is not open');return super.historyTail(id,signal)}
  override async search(id:string,text:string,after?:string,limit=20,signal?:AbortSignal){if(id!==this.wanted||!this.watchReady)throw new ProtocolError('Conversation is not open');const s=this.scoped(signal,id);try{return await super.search(id,text,after,limit,s.signal)}finally{s.done()}}
  override async getInteraction(id:string,key:string,signal?:AbortSignal){if(id!==this.wanted)throw new ProtocolError('Conversation is not open');const s=this.scoped(signal,id);try{return await super.getInteraction(id,key,s.signal)}finally{s.done()}}
  override async answerVaultPrompt(item:VaultPrompt,answer:VaultPromptAnswer){if(item.thread_id!==this.wanted||!this.watchReady)throw new ProtocolError('Conversation is not open');return super.answerVaultPrompt(item,answer)}
  override async answerInteraction(item:Interaction,choice:string){if(item.thread_id!==this.wanted||!this.watchReady)throw new ProtocolError('Conversation is not open');return super.answerInteraction(item,choice)}
  // Attachment bytes are immutable per id, so no change hint can be missed: page ownership and
  // release-abort scope suffice. Waiting for the watch ack here made images fail during reconnects.
  override async getAttachment(id:string,key:string,signal?:AbortSignal){if(id!==this.wanted)throw new ProtocolError('Conversation is not open');const s=this.scoped(signal,id);try{return await super.getAttachment(id,key,s.signal)}finally{s.done()}}
  override async download(id:string,key:string,signal?:AbortSignal){if(id!==this.wanted)throw new ProtocolError('Conversation is not open');const s=this.scoped(signal,id);try{return await super.download(id,key,s.signal)}finally{s.done()}}
  override async upload(id:string,name:string,bytes:Uint8Array,signal?:AbortSignal){const s=this.scoped(signal,id);try{return await super.upload(id,name,bytes,s.signal)}finally{s.done();this.prune()}}
  override async thumbnail(id:string,key:string,signal?:AbortSignal,edge?:ThumbnailEdge){if(id!==this.wanted)throw new ProtocolError('Conversation is not open');const s=this.scoped(signal,id);try{return await super.thumbnail(id,key,s.signal,edge)}finally{s.done()}}
  override async thumbnailFile(id:string,key:string,destination:string,signal?:AbortSignal,edge?:ThumbnailEdge){if(id!==this.wanted)throw new ProtocolError('Conversation is not open');const s=this.scoped(signal,id);try{return await super.thumbnailFile(id,key,destination,s.signal,edge)}finally{s.done()}}
  // A range stream outlives this call (a playing video); its owner (the preview) ends it with `signal`.
  override async attachmentRange(id:string,key:string,range:string|undefined,signal?:AbortSignal){if(id!==this.wanted)throw new ProtocolError('Conversation is not open');return super.attachmentRange(id,key,range,signal)}
  override async downloadFile(id:string,key:string,destination:string,signal?:AbortSignal,onProgress?:TransferProgress){if(id!==this.wanted)throw new ProtocolError('Conversation is not open');const s=this.scoped(signal,id);try{return await super.downloadFile(id,key,destination,s.signal,onProgress)}finally{s.done()}}
  override async uploadChunked(id:string,name:string,size:number,read:ChunkReader,signal?:AbortSignal,onProgress?:(sent:number,size:number)=>void){const s=this.scoped(signal,id);try{return await super.uploadChunked(id,name,size,read,s.signal,onProgress)}finally{s.done();this.prune()}}
  override async uploadFile(id:string,name:string,file:LocalFile,signal?:AbortSignal){const s=this.scoped(signal,id);try{return await super.uploadFile(id,name,file,s.signal)}finally{s.done();this.prune()}}

  private async runLive(controller:AbortController):Promise<void>{
    let retries=0;
    try{
      while(!controller.signal.aborted&&this.liveController===controller){
        const attempt=new AbortController(),abort=()=>attempt.abort();controller.signal.addEventListener('abort',abort,{once:true});this.attempt=attempt;
        let openedSocket:Socket|undefined;
        let retryAfter=0;
        try{
          this.scheduleRetry(null);
          this.state(retries?'retrying':'connecting');
          let deadline:ReturnType<typeof setTimeout>|undefined;
          const opening=this.liveOptions.socket.connect('/v1/live',this.token(),attempt.signal);
          void opening.then(s=>{openedSocket=s;if(attempt.signal.aborted)s.close()},()=>{});
          const [caps,socket]=await Promise.all([this.capabilities(attempt.signal),Promise.race([opening,new Promise<Socket>((_,reject)=>{deadline=setTimeout(()=>reject(new TimeoutError('WebSocket connection timed out')),this.liveOptions.connectTimeoutMs??10_000)})])]).finally(()=>clearTimeout(deadline));
          if(caps.open_session_live!==true)throw new ProtocolError('Server does not support scoped live conversations');
          openedSocket=socket;
          if(attempt.signal.aborted){socket.close();break}
          if(!socket.send)throw new ProtocolError('Live transport requires send support');
          this.liveSocket=socket;this.hello=false;this.watchId=String(++this.watchNumber);
          await this.watchSocket(socket,attempt,()=>retries=0);
        }catch(error){
          if(controller.signal.aborted)break;
          const value=error instanceof LiveProtocolError?new ProtocolError(error.message):error instanceof Error?error:new Error('Live connection failed');this.liveOptions.onError?.(value);
          if(!isRetryableError(value)){this.state(value instanceof HttpError&&(value.status===401||value.status===403)?'blocked':'suspended');this.failOpening(value);break}
          if(value instanceof HttpError&&value.status===429&&Number.isFinite(value.retryAfterMs)&&value.retryAfterMs!>0)retryAfter=value.retryAfterMs!;
        }finally{attempt.abort();controller.signal.removeEventListener('abort',abort);openedSocket?.close();if(this.attempt===attempt){this.failLive=undefined;this.liveSocket=null;this.attempt=null;this.hello=false;this.watchReady=false}}
        if(controller.signal.aborted)break;
        const delays=this.liveOptions.backoffMs?.length?this.liveOptions.backoffMs:[200,500,1000,2000,5000];
        const base=delays[Math.min(retries++,delays.length-1)];
        const spread=Math.min(0.5,Math.max(0,this.liveOptions.backoffJitter??0));
        const backoff=spread?Math.max(0,Math.round(base*(1-spread+Math.random()*2*spread))):base;
        const delay=Math.max(backoff,retryAfter);
        this.scheduleRetry(Date.now()+delay);this.state('retrying');
        // Only an ordinary backoff may end early on a device network change.
        let woken=false;
        const early=new AbortController(),stop=()=>early.abort();controller.signal.addEventListener('abort',stop,{once:true});
        if(retryAfter===0)this.retryWake=()=>{woken=true;early.abort()};
        try{await wait(delay,early.signal)}catch{if(!woken)break}
        finally{this.retryWake=null;controller.signal.removeEventListener('abort',stop)}
        if(controller.signal.aborted)break;
        if(woken)retries=0;
      }
    }finally{if(this.liveController===controller){this.scheduleRetry(null);this.liveController=null}}
  }
  private watchSocket(socket:Socket,attempt:AbortController,stable:()=>void):Promise<void>{
    return new Promise((resolve,reject)=>{
      let finished=false,awaitingPong=false;
      const interval=this.liveOptions.livenessMs??10_000;
      const idleInterval=Math.max(interval,this.liveOptions.idleLivenessMs??interval);
      const gap=()=>this.livenessIdle?idleInterval:interval;
      let ping:ReturnType<typeof setTimeout>|undefined,pong:ReturnType<typeof setTimeout>|undefined;
      // `since` is the last ping (or hello); the next ping is due one gap later.
      let since=0,due=Infinity;
      const schedule=(at:number)=>{clearTimeout(ping);due=at;ping=setTimeout(sendPing,Math.max(0,at-Date.now()))};
      const sendPing=()=>{
        ping=undefined;due=Infinity;if(awaitingPong||finished)return;
        awaitingPong=true;since=Date.now();
        pong=setTimeout(()=>finish(new TimeoutError('WebSocket liveness timed out')),interval);
        try{socket.send!('ping')}catch(error){finish(error)}
      };
      const handshake=setTimeout(()=>finish(new TimeoutError('hello timed out')),this.liveOptions.connectTimeoutMs??10_000);
      const finish=(error?:unknown)=>{if(finished)return;finished=true;clearTimeout(handshake);clearTimeout(pong);clearTimeout(ping);if(this.livenessChanged===reschedule)this.livenessChanged=null;if(this.probeLiveness===probe)this.probeLiveness=null;attempt.signal.removeEventListener('abort',abort);attempt.abort();socket.close();if(error)reject(error);else resolve()};
      // Leaving idle only brings the next ping forward; entering idle takes effect after it.
      const reschedule=()=>{if(!finished&&this.hello&&!awaitingPong&&since+gap()<due)schedule(since+gap())};
      const probe=()=>{if(!finished&&this.hello&&!awaitingPong)sendPing()};
      const abort=()=>finish();attempt.signal.addEventListener('abort',abort,{once:true});
      const failure=(error:unknown)=>{if(!attempt.signal.aborted&&!(error instanceof Error&&error.message==='aborted'))finish(error)};
      this.failLive=failure;
      socket.onClose(()=>finish());
      socket.onMessage(data=>{
        if(finished)return;
        try{
          if(data==='pong'){if(!this.hello)throw new ProtocolError('pong before hello');awaitingPong=false;clearTimeout(pong);stable();schedule(since+gap());return}
          const frame=parseLiveFrame(JSON.parse(data));
          if(frame.type==='hello'){
            if(this.hello)throw new ProtocolError('duplicate live hello');this.hello=true;clearTimeout(handshake);
            // Online at hello: sends, receipts and open pages need only the socket. The last
            // directory stays visible while a background walk replaces it in one step;
            // availability checks wait for isCatalogueReady, never for this state.
            this.state('online');this.connectionReady(frame);
            void this.refreshDirectory(attempt.signal).catch(failure);
            since=Date.now();this.livenessChanged=reschedule;this.probeLiveness=probe;schedule(since+gap());
          }else if(!this.hello)throw new ProtocolError('live notification before hello');
          else if(frame.type==='directory_changed')this.directoryChangeFrame(frame,attempt.signal,failure);
          else if(frame.type==='session_state'){
            const t=this.threads.get(frame.thread_id);
            if(t){this.threads.set(t.id,{...t,running:frame.running});this.changed()}
            else void this.refreshDirectory(attempt.signal).catch(failure);
            this.sessionStateChanged(frame.thread_id,frame.running);
          }else this.scopedFrame(frame);
        }catch(error){finish(error)}
      });
      if(attempt.signal.aborted)finish();
    });
  }
}
