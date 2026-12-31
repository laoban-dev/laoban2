import type {Jcl,WorkerEvidenceStore,WorkerView} from '@laoban/worker';

export interface LogOptions {readonly follow?:boolean;readonly jcl?:string|undefined;readonly registrationOnly?:boolean}
function namedWorker(views:readonly WorkerView[],name:string):WorkerView|undefined {
    const exact=views.find(v=>v.registration.id===name);
    if(exact)return exact;
    const matches=views.filter(v=>v.registration.name===name);
    if(matches.length>1)throw Error('Ambiguous worker name: '+name+'; use its registration ID');
    return matches[0];
}
async function readSelected(store:WorkerEvidenceStore,id:string,belongs:(job:Jcl)=>boolean){
    const job=await store.job(id);
    if(!job||!belongs(job))throw Error('No matching JCL: '+id);
    return job;
}
async function latestAccepted(store:WorkerEvidenceStore,belongs:(job:Jcl)=>boolean){
    const jobs=(await store.jobs()).filter(belongs).sort((a,b)=>b.sessionId.localeCompare(a.sessionId,undefined,{numeric:true}));
    for(const job of jobs){
        if(job.script&&(await store.state(job.sessionId)).admission?.status==='accepted')return job;
    }
    return undefined;
}
export async function selectWorkerJob(store:WorkerEvidenceStore,views:readonly WorkerView[],name:string,options:LogOptions){
    const worker=options.registrationOnly?views.find(v=>v.registration.id===name):namedWorker(views,name);
    const belongs=(job:Jcl)=>options.registrationOnly||worker?.registration.id===name?job.workerId===name:
        job.workerId===name||job.workerId===worker?.registration.id||job.workerName===name;
    if(options.registrationOnly){
        const id=options.jcl??worker?.heartbeat.sessionId;
        if(id){const job=await store.job(id);return job&&belongs(job)?job:undefined;}
        return latestAccepted(store,belongs);
    }
    if(options.jcl)return readSelected(store,options.jcl,belongs);
    if(worker?.heartbeat.sessionId)return readSelected(store,worker.heartbeat.sessionId,job=>job.workerId===worker.registration.id);
    const job=await latestAccepted(store,belongs);
    if(!job)throw Error('No accepted script jobs for worker: '+name);
    return job;
}


export async function acceptedScriptState(store:WorkerEvidenceStore,job:Jcl){
    const state=await store.state(job.sessionId);
    return job.script&&state.admission?.status==='accepted'?state:undefined;
}
