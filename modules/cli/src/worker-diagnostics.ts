import {discoverWorkerPool,formatWorkerDuration} from '@laoban/worker';
import type {WorkerStore,WorkerConcurrency,WorkerView} from '@laoban/worker';
import {ageMs,workerPoolDiagnostics} from '@laoban/node-worker';

export {formatWorkerDuration};
const elapsed=(ms:number|undefined)=>ms===undefined?'unknown':formatWorkerDuration(ms);
type Diagnostics=Awaited<ReturnType<typeof workerPoolDiagnostics>>['live'][number]['diagnostics']['job'];
function concurrencyText(limits:WorkerConcurrency|undefined,override:number|undefined){
    if(!limits)return override===undefined?'unknown':override+' local (other limits unknown)';
    return (override??limits.localWorkers)+' local / '+(limits.pnpmWorkspaceConcurrency??'default')+' pnpm / '+
        (limits.nodeTestConcurrency??'default')+' node / '+(limits.isolatedNodeTestConcurrency??limits.nodeTestConcurrency??'default')+' isolated node';
}
function stageText(stage:string|undefined){
    if(!stage)return 'unavailable';
    return stage.replace(/^(\d+\.\d+)s /, (prefix,seconds:string)=>Number(seconds)>=60?formatWorkerDuration(Number(seconds)*1000)+' ':prefix);
}
function jobLines(job:Diagnostics){
    if(!job)return ['  Job details unavailable'];
    return [
        '  '+(job.deliveryLabel?job.deliveryLabel+' — ':'')+job.script+' '+job.project+' @ '+job.revision,
        '  Session: '+(job.session??'none')+'; '+(job.result??job.admission??'admission unknown')+'; elapsed '+elapsed(job.elapsedMs),
        '  Last observed stage: '+stageText(job.lastStage)+'; last console output: '+elapsed(job.lastOutputAgeMs)+(job.lastOutputAgeMs===undefined?'':' ago')
    ];
}
function workerHeading(view:WorkerView,now:number){
    const {registration,heartbeat}=view;
    return registration.name+'  '+heartbeat.status+'  heartbeat '+formatWorkerDuration(ageMs(now,heartbeat.timestamp))+' ago'+
        (heartbeat.sessionId?'  JCL '+heartbeat.sessionId:'')+(heartbeat.execution?'':'  (no execution capability)');
}
export async function workerList(store:WorkerStore,now:number,expiryMs:number,json:boolean){
    const pool=await discoverWorkerPool(store,now,expiryMs);
    const {live:rows,summary}=await workerPoolDiagnostics(store,pool,now);
    if(json)return JSON.stringify(rows,null,2)+'\n';
    if(!rows.length&&!pool.expired.length)return 'No live workers\n';
    const lines=['Pool: '+summary];
    for(const row of [...rows].sort((a,b)=>a.registration.name.localeCompare(b.registration.name,undefined,{numeric:true}))){
        lines.push(workerHeading(row,now));
        lines.push('  Uptime: '+elapsed(row.diagnostics.uptimeMs)+'; parallelism: '+concurrencyText(row.heartbeat.concurrency,row.diagnostics.job?.workerOverride));
        // Registration IDs stay in JSON and are displayed for ambiguous names.
        if(rows.filter(other=>other.registration.name===row.registration.name).length>1)lines.push('  ID: '+row.registration.id);
        if(row.heartbeat.sessionId)lines.push(...jobLines(row.diagnostics.job));
    }
    for(const view of pool.expired)lines.push(view.registration.name+'  expired heartbeat '+formatWorkerDuration(ageMs(now,view.heartbeat.timestamp))+' ago'+
        (view.heartbeat.sessionId?'  last JCL '+view.heartbeat.sessionId:''));
    return lines.join('\n')+'\n';
}
