import {awaitJob,isLive} from '@laoban/worker';
import type {Jcl,WorkerClock,WorkerStore,WorkerTiming,WorkerView} from '@laoban/worker';
import {workerConsole} from '@laoban/node-worker';

interface LogOptions {readonly follow?:boolean;readonly jcl?:string}
function namedWorker(views:readonly WorkerView[],name:string):WorkerView|undefined {
    const exact=views.find(v=>v.registration.id===name);
    if(exact)return exact;
    const matches=views.filter(v=>v.registration.name===name);
    if(matches.length>1)throw Error('Ambiguous worker name: '+name+'; use its registration ID');
    return matches[0];
}
async function readSelected(store:WorkerStore,id:string,belongs:(job:Jcl)=>boolean){
    const job=await store.job(id);
    if(!job||!belongs(job))throw Error('No matching JCL: '+id);
    return job;
}
async function latestAccepted(store:WorkerStore,belongs:(job:Jcl)=>boolean){
    const jobs=(await store.jobs()).filter(belongs).sort((a,b)=>b.sessionId.localeCompare(a.sessionId,undefined,{numeric:true}));
    for(const job of jobs){
        if(job.script&&(await store.state(job.sessionId)).admission?.status==='accepted')return job;
    }
    return undefined;
}
async function selectJob(store:WorkerStore,views:readonly WorkerView[],name:string,options:LogOptions){
    const worker=namedWorker(views,name);
    const belongs=(job:Jcl)=>worker?.registration.id===name?job.workerId===name:
        job.workerId===name||job.workerId===worker?.registration.id||job.workerName===name;
    if(options.jcl)return readSelected(store,options.jcl,belongs);
    if(worker?.heartbeat.sessionId)return readSelected(store,worker.heartbeat.sessionId,job=>job.workerId===worker.registration.id);
    const job=await latestAccepted(store,belongs);
    if(!job)throw Error('No accepted script jobs for worker: '+name);
    return job;
}

/** Pin a single JCL. Following never initiates, retries or stops work. */
export async function showWorkerLog(store:WorkerStore,clock:WorkerClock,timing:WorkerTiming,name:string,options:LogOptions,output:(text:string)=>void){
    const views=await store.workers();
    const live=views.filter(v=>isLive(v.heartbeat,clock.now(),timing.expiryMs));
    const job=await selectJob(store,live,name,options);
    const state=await store.state(job.sessionId);
    if(!job.script||state.admission?.status!=='accepted')throw Error('No accepted script console for JCL '+job.sessionId);
    const console=workerConsole(output,true);
    const poll=()=>console.poll(store.jobDirectory(job.sessionId));
    let exists=await poll();
    if(options.follow&&!state.result){
        const owner=live.find(v=>v.registration.id===job.workerId&&v.heartbeat.sessionId===job.sessionId);
        // A completed result can race discovery of a stopped worker.
        try{
            if(owner)await awaitJob(store,job,clock,timing,owner.heartbeat,async heartbeat=>{
                await poll();
                if(heartbeat.sessionId!==job.sessionId&&!(await store.state(job.sessionId)).result)
                    throw Error('Worker no longer reports JCL '+job.sessionId);
            });
        }finally{
            exists=await poll();console.flush();
        }
        const final=await store.state(job.sessionId);
        if(!final.result)throw Error('Worker job has no definitive result: '+job.sessionId);
        if(!exists)throw Error('No console output recorded for JCL '+job.sessionId);
        return;
    }
    console.flush();
    if(!exists)throw Error('No console output recorded yet for JCL '+job.sessionId);
}
