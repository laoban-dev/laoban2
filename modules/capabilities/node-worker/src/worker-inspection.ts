import {observeWorkerPool,workerPoolSummary,validId} from '@laoban/worker';
import type {WorkerEvidenceStore,WorkerView,WorkerPoolDiagnostics,WorkerConsoleObservation} from '@laoban/worker';
import {ageMs,workerJobDiagnostics,readConsoleTail} from './diagnostics';
import {selectWorkerJob,acceptedScriptState} from './worker-log-selection';

type Pool=Awaited<ReturnType<typeof observeWorkerPool>>;
const uptime=(view:WorkerView,now:number)=>view.heartbeat.startedAt===undefined?undefined:ageMs(now,view.heartbeat.startedAt);

export async function workerPoolDiagnostics(store:WorkerEvidenceStore,pool:Pool,now:number):Promise<WorkerPoolDiagnostics>{
    const live=await Promise.all(pool.live.map(async view=>({...view,diagnostics:{
        heartbeatAgeMs:ageMs(now,view.heartbeat.timestamp),uptimeMs:uptime(view,now),
        job:await workerJobDiagnostics(store,view,now)
    }})));
    return {observedAt:now,summary:workerPoolSummary(pool.live,pool.expired),live,
        expired:pool.expired.map(view=>({...view,heartbeatAgeMs:ageMs(now,view.heartbeat.timestamp)}))};
}
export async function inspectWorkerPool(store:WorkerEvidenceStore,now:number,expiryMs:number){
    return workerPoolDiagnostics(store,await observeWorkerPool(store,now,expiryMs),now);
}

const unavailable=(reason:string):WorkerConsoleObservation=>({kind:'unavailable',reason});

export async function inspectWorkerConsole(store:WorkerEvidenceStore,registrationId:string,sessionId?:string):Promise<WorkerConsoleObservation>{
    if(!validId(registrationId)||(sessionId!==undefined&&!validId(sessionId)))return unavailable('Invalid worker or JCL identifier');
    const views=await store.workers();
    const job=await selectWorkerJob(store,views,registrationId,{jcl:sessionId,registrationOnly:true});
    if(!job||!await acceptedScriptState(store,job))return unavailable('No matching accepted script job');
    try{
        const tail=await readConsoleTail(store.jobDirectory(job.sessionId),65536);
        return {kind:'console',sessionId:job.sessionId,text:tail.text,truncated:tail.truncated};
    }catch(error){
        if((error as NodeJS.ErrnoException).code==='ENOENT')return unavailable('No console output recorded yet');
        throw error;
    }
}
