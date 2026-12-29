import {discoverWorkerPool,workerPoolSummary} from '@laoban/worker';
import type {WorkerStore} from '@laoban/worker';
import {ageMs,workerJobDiagnostics} from '@laoban/node-worker';

const seconds=(ms:number)=>Math.floor(ms/1000)+'s';
const elapsed=(ms:number|undefined)=>ms===undefined?'unknown':seconds(ms);

type Diagnostics=Awaited<ReturnType<typeof workerJobDiagnostics>>;
function jobLines(job:Diagnostics){
    if(!job)return ['  Job details unavailable'];
    return [
        '  '+(job.deliveryLabel?job.deliveryLabel+' — ':'')+job.script+' '+job.project+' @ '+job.revision,
        '  Session: '+(job.session??'none')+'; '+(job.result??job.admission??'admission unknown')+'; elapsed '+elapsed(job.elapsedMs),
        '  Last observed stage: '+(job.lastStage??'unavailable')+'; last console output: '+elapsed(job.lastOutputAgeMs)+(job.lastOutputAgeMs===undefined?'':' ago')
    ];
}
export async function workerList(store:WorkerStore,now:number,expiryMs:number,json:boolean){
    const pool=await discoverWorkerPool(store,now,expiryMs);
    const rows=await Promise.all(pool.live.map(async view=>({...view,diagnostics:{
        heartbeatAgeMs:ageMs(now,view.heartbeat.timestamp),
        job:await workerJobDiagnostics(store,view,now)
    }})));
    if(json)return JSON.stringify(rows,null,2)+'\n';
    if(!rows.length&&!pool.expired.length)return 'No live workers\n';
    const lines=['Pool: '+workerPoolSummary(pool.live,pool.expired)];
    for(const row of rows){
        const {registration,heartbeat,diagnostics}=row;
        lines.push(registration.id+'  '+registration.name+'  '+heartbeat.status+'  heartbeat '+seconds(diagnostics.heartbeatAgeMs)+' ago'+
            (heartbeat.sessionId?'  JCL '+heartbeat.sessionId:'')+(heartbeat.execution?'':'  (no execution capability)'));
        if(heartbeat.sessionId)lines.push(...jobLines(diagnostics.job));
    }
    for(const view of pool.expired)lines.push(view.registration.id+'  '+view.registration.name+'  expired heartbeat '+seconds(ageMs(now,view.heartbeat.timestamp))+' ago'+
        (view.heartbeat.sessionId?'  last JCL '+view.heartbeat.sessionId:''));
    return lines.join('\n')+'\n';
}
