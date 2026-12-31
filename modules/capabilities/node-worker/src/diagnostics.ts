import {open,stat} from 'node:fs/promises';
import {join} from 'node:path';
import type {WorkerView,WorkerEvidenceStore,WorkerJobDiagnostics} from '@laoban/worker';

export const ageMs=(now:number,timestamp:number)=>Math.max(0,now-timestamp);

// A diagnostic is observational only. Missing, partially copied or unreadable
// evidence must not prevent listing the rest of the pool.
const optional=async<T>(read:()=>Promise<T>):Promise<T|undefined>=>{
    try{return await read();}catch{return undefined;}
};
const singleLine=(value:unknown)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,256):undefined;

export async function readConsoleTail(directory:string,maxBytes:number){
    const file=await open(join(directory,'console.log'),'r');
    try{
        const info=await file.stat();
        const offset=Math.max(0,info.size-maxBytes);
        const buffer=Buffer.alloc(info.size-offset);
        const {bytesRead}=await file.read(buffer,0,buffer.length,offset);
        return {text:buffer.subarray(0,bytesRead).toString('utf8'),truncated:offset>0,mtimeMs:info.mtimeMs};
    }finally{await file.close();}
}
async function consoleProgress(directory:string,now:number){
    const tail=await readConsoleTail(directory,8192);
    const lines=tail.text.split(/\r?\n/);
    if(tail.truncated)lines.shift(); // bounded read may start inside a line
    // The compact validation reporter writes start and completion lines.
    // Report the last observed marker, not a claim that this phase is still
    // running (phases may overlap and the worker may be finalising evidence).
    const marker=lines.reverse().find(line=>/^\s+\d+\.\d{2}s .+(?:…|: \d+\.\d{2}s)/.test(line));
    return {lastOutputAgeMs:ageMs(now,tail.mtimeMs),lastStage:singleLine(marker?.trim())};
}

export async function workerJobDiagnostics(store:WorkerEvidenceStore,view:WorkerView,now:number):Promise<WorkerJobDiagnostics|undefined>{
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
