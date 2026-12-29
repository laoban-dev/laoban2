import {open,stat} from 'node:fs/promises';
import {join} from 'node:path';
import type {WorkerView,WorkerStore} from '@laoban/worker';

export const ageMs=(now:number,timestamp:number)=>Math.max(0,now-timestamp);

// A diagnostic is observational only. Missing, partially copied or unreadable
// evidence must not prevent listing the rest of the pool.
const optional=async<T>(read:()=>Promise<T>):Promise<T|undefined>=>{
    try{return await read();}catch{return undefined;}
};
const singleLine=(value:unknown)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,256):undefined;

async function consoleProgress(directory:string,now:number){
    const file=await open(join(directory,'console.log'),'r');
    try{
        const info=await file.stat();
        const offset=Math.max(0,info.size-8192);
        const buffer=Buffer.alloc(info.size-offset);
        const {bytesRead}=await file.read(buffer,0,buffer.length,offset);
        const lines=buffer.subarray(0,bytesRead).toString('utf8').split(/\r?\n/);
        if(offset)lines.shift(); // bounded read may start inside a line
        // The compact validation reporter writes start and completion lines.
        // Report the last observed marker, not a claim that this phase is still
        // running (phases may overlap and the worker may be finalising evidence).
        const marker=lines.reverse().find(line=>/^\s+\d+\.\d{2}s .+(?:…|: \d+\.\d{2}s)/.test(line));
        return {lastOutputAgeMs:ageMs(now,info.mtimeMs),lastStage:singleLine(marker?.trim())};
    }finally{await file.close();}
}

export async function workerJobDiagnostics(store:WorkerStore,view:WorkerView,now:number){
    const id=view.heartbeat.sessionId;
    if(!id)return undefined;
    const directory=store.jobDirectory(id);
    const jcl=await optional(()=>store.job(id));
    if(!jcl||jcl.sessionId!==id||jcl.workerId!==view.registration.id)return undefined;
    const state=await optional(()=>store.state(id));
    const accepted=state?.admission?.status==='accepted'?
        await optional(()=>stat(join(directory,'acceptance.json'))):undefined;
    const progress=await optional(()=>consoleProgress(directory,now));
    const acceptedAt=view.heartbeat.acceptedAt??accepted?.mtimeMs;
    return {project:singleLine(jcl.project),revision:jcl.sha,script:singleLine(jcl.script?.name)??'Git synchronisation',
        deliveryLabel:singleLine(jcl.script?.deliveryLabel),session:jcl.script?.session,
        admission:state?.admission?.status,result:state?.result?.status,workerOverride:workerOverride(jcl.args),
        elapsedMs:acceptedAt===undefined?undefined:ageMs(now,acceptedAt),...progress};
}

function workerOverride(args:readonly string[]){
    const separator=args.indexOf('--');
    const options=separator<0?args:args.slice(0,separator);
    const raw=options.find(arg=>arg.startsWith('--workers='))?.slice('--workers='.length);
    const count=Number(raw);
    return raw&&/^\d+$/.test(raw)&&Number.isSafeInteger(count)&&count>0?count:undefined;
}
