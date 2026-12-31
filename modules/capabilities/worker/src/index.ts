/** Environment workers execute complete invocations, not scheduler instances. */
export interface WorkerRegistration {
    readonly id:string;
    readonly name:string;
}
export interface WorkerConcurrency {
    readonly localWorkers:number;
    readonly pnpmWorkspaceConcurrency?:number;
    readonly nodeTestConcurrency?:number;
    readonly isolatedNodeTestConcurrency?:number;
}
export interface Heartbeat {
    readonly timestamp:number;
    readonly status:'idle'|'busy'|'stopping';
    readonly sessionId?:string;
    readonly repositories?:Readonly<Record<string,string>>;
    readonly execution?:true;
    readonly startedAt?:number;
    readonly acceptedAt?:number;
    readonly concurrency?:WorkerConcurrency;
}
export interface WorkerView {readonly registration:WorkerRegistration;readonly heartbeat:Heartbeat}
export type GitTransfer='none'|'full'|'incremental';
export interface ScriptInvocation {
    readonly name:string;
    readonly directory:string;
    readonly workspace:string;
    readonly session:string;
    readonly rootCommand:string;
    readonly deliveryLabel?:string|undefined;
}
export interface Jcl {
    /** Independent JCL directory ID; the historic wire field is not a Laoban session ID. */
    readonly sessionId:string;
    readonly workerId:string;
    readonly workerName?:string;
    readonly project:string;
    readonly sha:string;
    readonly args:readonly string[];
    /** A synchronisation-only JCL has no command to execute. */
    readonly sync?:GitTransfer;
    readonly script?:ScriptInvocation;
}
export type Admission={readonly status:'accepted'}|{readonly status:'rejected';readonly reason:string};
export type JobResult=({readonly status:'succeeded'}|{readonly status:'failed';readonly reason:string}) & {readonly revision?:string};
export interface JobState {readonly admission?:Admission;readonly result?:JobResult}
export interface WorkerStore {
    publish(registration:WorkerRegistration,heartbeat:Heartbeat):Promise<void>;
    workers():Promise<readonly WorkerView[]>;
    removeExpired(id:string,cutoff:number):Promise<void>;
    unregister(id:string):Promise<void>;
    requestStop(id:string):Promise<void>;
    stopRequested(id:string):Promise<boolean>;
    /** Allocate an independent JCL identifier and publish the offer atomically. */
    submitNew(jcl:Omit<Jcl,'sessionId'>,writeBundle?:(destination:string)=>Promise<void>):Promise<Jcl>;
    submit(jcl:Jcl,writeBundle?:(destination:string)=>Promise<void>):Promise<void>;
    offers(workerId:string):Promise<readonly Jcl[]>;
    job(sessionId:string):Promise<Jcl|undefined>;
    jobs():Promise<readonly Jcl[]>;
    admit(sessionId:string,admission:Admission):Promise<void>;
    finish(sessionId:string,result:JobResult):Promise<void>;
    state(sessionId:string):Promise<JobState>;
    jobDirectory(sessionId:string):string;
}
export interface WorkerTiming {readonly heartbeatMs:number;readonly expiryMs:number;readonly pollMs:number}
export interface WorkerClock {now():number;sleep(ms:number):Promise<void>}
export type JobExecutor=(jcl:Jcl,evidenceDirectory:string)=>Promise<JobResult>;
export const validId=(id:unknown):id is string=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)&&! /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id);
export const validSha=(sha:unknown):sha is string=>typeof sha==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha);
export const validRelativeDirectory=(path:unknown):path is string=>typeof path==='string'&&(path==='.'||
    path.split('/').every(part=>part.length>0&&part!=='.'&&part!=='..'&&!/[\\:\x00-\x1f]/.test(part)));
const validScriptName=(name:unknown):name is string=>typeof name==='string'&&!!name.trim()&&!name.includes('\0')&&!name.startsWith('-');
function validScriptArguments(args:readonly string[],name:string):boolean{
    if(args[0]!==name)return false;
    for(const arg of args.slice(1)){
        if(arg==='--')return true; // subsequent values are template arguments
        if(!/^--(?:all|build|make|show-command|verbose|no-reduction)$/.test(arg)&&
            !/^--(?:module|component|project|folder|links-order|workers)=/.test(arg))return false;
    }
    return true;
}
export function parseJcl(raw:unknown):Jcl {
    if(!raw||typeof raw!=='object')throw Error('Invalid JCL');
    const j=raw as Partial<Jcl>;
    if(!validId(j.sessionId)||!validId(j.workerId)||typeof j.project!=='string'||!j.project.trim()||
        !validSha(j.sha)||!Array.isArray(j.args)||!j.args.every(a=>typeof a==='string'&&!a.includes('\0'))||
        (j.sync===undefined?!j.args.length||j.script!==undefined:!['none','full','incremental'].includes(j.sync)||
            (j.script===undefined?j.args.length!==0:!j.script||!validScriptName(j.script.name)||!validScriptArguments(j.args,j.script.name)||!validRelativeDirectory(j.script.directory)||
                !validRelativeDirectory(j.script.workspace)||!validId(j.script.session)||!validScriptName(j.script.rootCommand))))
        throw Error('Invalid JCL: expected sessionId, workerId, project, full Git SHA and arguments');
    return {sessionId:j.sessionId,workerId:j.workerId,...(typeof j.workerName==='string'?{workerName:j.workerName}:{}),project:j.project,sha:j.sha,args:[...j.args],...(j.sync===undefined?{}:{sync:j.sync}),...(j.script?{script:j.script}:{})};
}
export const isLive=(heartbeat:Heartbeat,now:number,expiryMs:number)=>heartbeat.timestamp>now-expiryMs;
export type WorkerEvidenceStore=Pick<WorkerStore,'workers'|'job'|'jobs'|'state'|'jobDirectory'>;
export async function observeWorkerPool(store:Pick<WorkerStore,'workers'>,now:number,expiryMs:number) {
    const views=await store.workers();
    const live=views.filter(v=>isLive(v.heartbeat,now,expiryMs));
    const expired=views.filter(v=>!isLive(v.heartbeat,now,expiryMs));
    return {live,expired};
}
export async function discoverWorkerPool(store:WorkerStore,now:number,expiryMs:number) {
    const pool=await observeWorkerPool(store,now,expiryMs);
    for(const v of pool.expired)await store.removeExpired(v.registration.id,now-expiryMs);
    return pool;
}
export async function discoverWorkers(store:WorkerStore,now:number,expiryMs:number):Promise<readonly WorkerView[]> {
    return (await discoverWorkerPool(store,now,expiryMs)).live;
}
export const availableWorker=(v:WorkerView)=>v.heartbeat.execution===true&&v.heartbeat.status==='idle';
export function workerPoolSummary(live:readonly WorkerView[],expired:readonly WorkerView[]):string {
    const available=live.filter(availableWorker).length;
    const busy=live.filter(v=>v.heartbeat.execution&&v.heartbeat.status==='busy').length;
    const stopping=live.filter(v=>v.heartbeat.status==='stopping').length;
    const other=live.length-available-busy-stopping;
    return available+' available, '+busy+' busy, '+stopping+' stopping, '+other+' without execution capability, '+expired.length+' expired';
}
const failure=(e:unknown):JobResult=>({status:'failed',reason:e instanceof Error?e.message:String(e)});
export interface WorkerCapabilities {
    readonly repositories?:()=>Readonly<Record<string,string>>;
    readonly accepts?:(jcl:Jcl)=>boolean;
    readonly concurrency?:WorkerConcurrency;
    readonly execution?:true;
}
/** One serial admission loop, independent of the asynchronous job. Stop drains
 * accepted work; no new work is accepted after stop has been observed. */
export async function runWorker(store:WorkerStore,registration:WorkerRegistration,timing:WorkerTiming,clock:WorkerClock,
                                execute?:JobExecutor,stopping:()=>boolean=()=>false,onStart:()=>void=()=>{},capabilities:WorkerCapabilities={}):Promise<void> {
    type Active={jcl:Jcl;acceptedAt:number;result?:JobResult;done:Promise<void>};
    const startedAt=clock.now();
    let active:Active|undefined;
    let stopped=false,lastHeartbeat=-Infinity;
    const publish=async()=>{
        await store.publish(registration,{timestamp:clock.now(),startedAt,...(capabilities.concurrency?{concurrency:capabilities.concurrency}:{}),status:stopped?'stopping':active?'busy':'idle',
            ...(active?{sessionId:active.jcl.sessionId,acceptedAt:active.acceptedAt}:{}),
            ...(capabilities.repositories?{repositories:capabilities.repositories()}: {}),...(capabilities.execution?{execution:true as const}:{})});
        lastHeartbeat=clock.now();
    };
    try {
        await publish();onStart();
        for(;;){
            const stop=stopping()||await store.stopRequested(registration.id);
            if(stop&&!stopped){stopped=true;await publish();}
            if(active?.result){
                if(capabilities.repositories)await publish();
                await store.finish(active.jcl.sessionId,active.result);
                active=undefined;await publish();
            }
            if(stopped&&!active)return;
            if(clock.now()-lastHeartbeat>=timing.heartbeatMs)await publish();
            for(const jcl of await store.offers(registration.id)){
                // A decision is immutable and offers are addressed to this incarnation.
                if(stopped||active||!execute||capabilities.accepts?.(jcl)===false){
                    await store.admit(jcl.sessionId,{status:'rejected',reason:stopped?'Worker stopping':active?'Worker busy':'Production execution is not configured'});
                    continue;
                }
                await store.admit(jcl.sessionId,{status:'accepted'});
                const job:Active={jcl,acceptedAt:clock.now(),done:Promise.resolve()};
                active=job;
                job.done=Promise.resolve().then(()=>execute(jcl,store.jobDirectory(jcl.sessionId))).then(result=>{job.result=result;},e=>{job.result=failure(e);});
                await publish();
            }
            await clock.sleep(Math.min(timing.pollMs,timing.heartbeatMs));
        }
    } finally {
        // A transport failure cannot leave unobserved execution errors.
        if(active)await active.done;
        await store.unregister(registration.id);
    }
}
/** Poll an individual offer. No reoffer/retry in this phase. A missing
 * registration is tolerated until the last observed heartbeat expires. */
export async function awaitJob(store:WorkerStore,jcl:Jcl,clock:WorkerClock,timing:WorkerTiming,
                               initial:Heartbeat,onPoll:(heartbeat:Heartbeat)=>void|Promise<void>=()=>{}):Promise<JobResult|{readonly status:'rejected';readonly reason:string}> {
    let last=initial;
    for(;;){
        await onPoll(last);
        const state=await store.state(jcl.sessionId);
        if(state.admission?.status==='rejected')return state.admission;
        if(state.admission?.status==='accepted'&&state.result)return state.result;
        const worker=(await store.workers()).find(w=>w.registration.id===jcl.workerId);
        if(worker&&worker.heartbeat.timestamp>=last.timestamp)last=worker.heartbeat;
        if(!isLive(last,clock.now(),timing.expiryMs)){
            // Re-read after observing expiry: a completed result takes precedence.
            const final=await store.state(jcl.sessionId);
            if(final.admission?.status==='rejected')return final.admission;
            if(final.admission?.status==='accepted'&&final.result)return final.result;
            return {status:'failed',reason:'Worker heartbeat expired: '+jcl.workerId};
        }
        await clock.sleep(timing.pollMs);
    }
}

/** Select an idle execution-capable worker. Only explicit rejection permits
 * another offer; heartbeat loss is a terminal, potentially ambiguous failure. */
export async function dispatchJob(store:WorkerStore,clock:WorkerClock,timing:WorkerTiming,
    offer:(worker:WorkerView)=>Promise<Jcl>,poll:(job:Jcl)=>Promise<void>,waiting:(message:string)=>void):
    Promise<{job:Jcl;result:JobResult}> {
    let cursor='',nextReport=clock.now();
    const report=(message:string)=>{if(clock.now()>=nextReport){waiting(message);nextReport=clock.now()+20000;}};
    for(;;){
        const pool=await discoverWorkerPool(store,clock.now(),timing.expiryMs);
        const idle=pool.live.filter(availableWorker).sort((a,b)=>a.registration.id.localeCompare(b.registration.id));
        const worker=idle.find(w=>w.registration.id>cursor)??idle[0];
        if(!worker){report('Waiting for an available environment worker ('+workerPoolSummary(pool.live,pool.expired)+')');await clock.sleep(timing.pollMs);continue;}
        cursor=worker.registration.id;
        const job=await offer(worker);
        const result=await awaitJob(store,job,clock,timing,worker.heartbeat,async heartbeat=>{
            await poll(job);report('Waiting for worker '+worker.registration.name+' ('+job.sessionId+'; last heartbeat '+Math.floor(Math.max(0,clock.now()-heartbeat.timestamp)/1000)+'s ago)');
        });
        await poll(job);
        if(result.status!=='rejected')return {job,result};
        await clock.sleep(timing.pollMs);
    }
}
export * from './inspection';
