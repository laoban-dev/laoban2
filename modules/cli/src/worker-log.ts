import {awaitJob,isLive} from '@laoban/worker';
import type {WorkerClock,WorkerStore,WorkerTiming} from '@laoban/worker';
import {workerConsole,selectWorkerJob,acceptedScriptState} from '@laoban/node-worker';

import type {LogOptions} from '@laoban/node-worker';

/** Pin a single JCL. Following never initiates, retries or stops work. */
export async function showWorkerLog(store:WorkerStore,clock:WorkerClock,timing:WorkerTiming,name:string,options:LogOptions,output:(text:string)=>void){
    const views=await store.workers();
    const live=views.filter(v=>isLive(v.heartbeat,clock.now(),timing.expiryMs));
    const job=await selectWorkerJob(store,live,name,options);
    if(!job)throw Error('No accepted script jobs for worker: '+name);
    const state=await acceptedScriptState(store,job);
    if(!state)throw Error('No accepted script console for JCL '+job.sessionId);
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
