/** Environment workers execute complete invocations, not scheduler instances. */
export interface WorkerRegistration {
    readonly id:string;
    readonly name:string;
}
export interface Heartbeat {
    readonly timestamp:number;
    readonly status:'idle'|'busy'|'stopping';
    readonly sessionId?:string;
    readonly repositories?:Readonly<Record<string,string>>;
}
export interface WorkerView {readonly registration:WorkerRegistration;readonly heartbeat:Heartbeat}
export type GitTransfer='none'|'full'|'incremental';
export interface Jcl {
    /** Independent JCL directory ID; the historic wire field is not a Laoban session ID. */
    readonly sessionId:string;
    readonly workerId:string;
    readonly project:string;
    readonly sha:string;
    readonly args:readonly string[];
    /** A synchronisation-only JCL has no command to execute. */
    readonly sync?:GitTransfer;
}
export type Admission={readonly status:'accepted'}|{readonly status:'rejected';readonly reason:string};
export type JobResult={readonly status:'succeeded'}|{readonly status:'failed';readonly reason:string};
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
export function parseJcl(raw:unknown):Jcl {
    if(!raw||typeof raw!=='object')throw Error('Invalid JCL');
    const j=raw as Partial<Jcl>;
    if(!validId(j.sessionId)||!validId(j.workerId)||typeof j.project!=='string'||!j.project.trim()||
        !validSha(j.sha)||!Array.isArray(j.args)||!j.args.every(a=>typeof a==='string'&&!a.includes('\0'))||
        (j.sync===undefined?!j.args.length:!['none','full','incremental'].includes(j.sync)||j.args.length!==0))
        throw Error('Invalid JCL: expected sessionId, workerId, project, full Git SHA and arguments');
    return {sessionId:j.sessionId,workerId:j.workerId,project:j.project,sha:j.sha,args:[...j.args],...(j.sync===undefined?{}:{sync:j.sync})};
}
export const isLive=(heartbeat:Heartbeat,now:number,expiryMs:number)=>heartbeat.timestamp>now-expiryMs;
export async function discoverWorkers(store:WorkerStore,now:number,expiryMs:number):Promise<readonly WorkerView[]> {
    const views=await store.workers();
    const live=views.filter(v=>isLive(v.heartbeat,now,expiryMs));
    for(const v of views)if(!isLive(v.heartbeat,now,expiryMs))await store.removeExpired(v.registration.id,now-expiryMs);
    return live;
}
const failure=(e:unknown):JobResult=>({status:'failed',reason:e instanceof Error?e.message:String(e)});
export interface WorkerCapabilities {
    readonly repositories?:()=>Readonly<Record<string,string>>;
    readonly accepts?:(jcl:Jcl)=>boolean;
}
/** One serial admission loop, independent of the asynchronous job. Stop drains
 * accepted work; no new work is accepted after stop has been observed. */
export async function runWorker(store:WorkerStore,registration:WorkerRegistration,timing:WorkerTiming,clock:WorkerClock,
                                execute?:JobExecutor,stopping:()=>boolean=()=>false,onStart:()=>void=()=>{},capabilities:WorkerCapabilities={}):Promise<void> {
    type Active={jcl:Jcl;result?:JobResult;done:Promise<void>};
    let active:Active|undefined;
    let stopped=false,lastHeartbeat=-Infinity;
    const publish=async()=>{
        await store.publish(registration,{timestamp:clock.now(),status:stopped?'stopping':active?'busy':'idle',
            ...(active?{sessionId:active.jcl.sessionId}:{}),
            ...(capabilities.repositories?{repositories:capabilities.repositories()}: {})});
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
                const job:Active={jcl,done:Promise.resolve()};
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
                               initial:Heartbeat):Promise<JobResult|{readonly status:'rejected';readonly reason:string}> {
    let last=initial;
    for(;;){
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
