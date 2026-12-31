import {mkdir,readFile,writeFile,rm,lstat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {nextSequenceNumber} from '@laoban/filesystem';
import type {PathOperations,ReadDirectoryEntries,RenameFile} from '@laoban/filesystem';
import {parseJcl,validId,validSha,runWorker} from '@laoban/worker';
import type {Admission,Heartbeat,Jcl,JobResult,WorkerRegistration,WorkerStore,WorkerTiming,WorkerView,JobExecutor,WorkerCapabilities,WorkerConcurrency,WorkerEvidenceStore} from '@laoban/worker';

const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
const exists=(e:unknown)=>['EEXIST','ENOTEMPTY'].includes((e as NodeJS.ErrnoException)?.code??'');
const id=(value:string)=>{if(!validId(value))throw Error('Invalid worker or session identifier: '+value);return value;};
const read=async(path:string):Promise<unknown>=>{
    try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(missing(e))return undefined;throw e;}
};
const atomicWriter=(renameLocalFile:RenameFile)=>async(path:string,data:unknown)=>{
    const temp=path+'.'+randomUUID()+'.tmp';
    try{await writeFile(temp,JSON.stringify(data)+'\n',{flag:'wx'});await renameLocalFile(temp,path);}
    finally{await rm(temp,{force:true});}
};
const object=(raw:unknown):raw is Record<string,unknown>=>!!raw&&typeof raw==='object'&&!Array.isArray(raw);
const finite=(raw:unknown):raw is number=>typeof raw==='number'&&Number.isFinite(raw);
const positive=(raw:unknown):raw is number=>typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>0;
function concurrency(raw:unknown):WorkerConcurrency|undefined {
    if(!object(raw)||!positive(raw.localWorkers))return undefined;
    const result={localWorkers:raw.localWorkers};
    for(const key of ['pnpmWorkspaceConcurrency','nodeTestConcurrency','isolatedNodeTestConcurrency'] as const){
        if(positive(raw[key]))Object.assign(result,{[key]:raw[key]});
    }
    return result;
}
function heartbeat(raw:unknown):Heartbeat|undefined {
    if(raw===undefined)return undefined;
    if(!object(raw)||typeof raw.timestamp!=='number'||!Number.isFinite(raw.timestamp)||
        (raw.status!=='idle'&&raw.status!=='busy'&&raw.status!=='stopping')||
        (raw.sessionId!==undefined&&!validId(raw.sessionId))||(raw.status==='busy'&&raw.sessionId===undefined))
        throw Error('Invalid worker heartbeat');
    if(raw.execution!==undefined&&raw.execution!==true)throw Error('Invalid worker execution capability');
    const repositories=raw.repositories;
    if(repositories!==undefined&&(!object(repositories)||!Object.entries(repositories).every(([key,sha])=>key.trim()&&validSha(sha))))
        throw Error('Invalid worker repository inventory');
    const limits=concurrency(raw.concurrency);
    return {timestamp:raw.timestamp,status:raw.status,...(finite(raw.startedAt)?{startedAt:raw.startedAt}:{}),...(finite(raw.acceptedAt)?{acceptedAt:raw.acceptedAt}:{}),...(limits?{concurrency:limits}:{}),...(typeof raw.sessionId==='string'?{sessionId:raw.sessionId}:{}),...(repositories===undefined?{}:{repositories:repositories as Record<string,string>}),...(raw.execution===true?{execution:true as const}:{})};
}
function admission(raw:unknown):Admission|undefined {
    if(raw===undefined)return undefined;
    if(object(raw)&&raw.status==='accepted')return {status:'accepted'};
    if(object(raw)&&raw.status==='rejected'&&typeof raw.reason==='string')return {status:'rejected',reason:raw.reason};
    throw Error('Invalid JCL admission');
}
function result(raw:unknown):JobResult|undefined {
    if(raw===undefined)return undefined;
    if(object(raw)&&(raw.revision===undefined||validSha(raw.revision))){
        const revision=raw.revision===undefined?{}:{revision:raw.revision};
        if(raw.status==='succeeded')return {status:'succeeded',...revision};
        if(raw.status==='failed'&&typeof raw.reason==='string')return {status:'failed',reason:raw.reason,...revision};
    }
    throw Error('Invalid JCL result');
}
/** Trusted filesystem adapter. No paths from project names or command arguments.
 * Each published JCL is installed as a nonempty directory in one rename. */
export interface WorkerFilesystem {readonly paths:PathOperations;readonly readDirectoryEntries:ReadDirectoryEntries;readonly rename:RenameFile}
export async function localWorkerStore(root:string,files:WorkerFilesystem,clock=()=>new Date()):Promise<WorkerStore>{
    await mkdir(files.paths.join(root,'workers'),{recursive:true});
    await mkdir(files.paths.join(root,'jcl'),{recursive:true});
    return workerStore(root,files,clock);
}
/** Inspect an existing pool without creating directories or exposing mutation methods. */
export function observeLocalWorkerStore(root:string,files:WorkerFilesystem):WorkerEvidenceStore{
    const {workers,job,jobs,state,jobDirectory}=workerStore(root,{...files,readDirectoryEntries:async directory=>{
        try{return await files.readDirectoryEntries(directory);}
        catch(error){if(missing(error))return [];throw error;}
    }},()=>new Date());
    return {workers,job,jobs,state,jobDirectory};
}
function workerStore(root:string,files:WorkerFilesystem,clock:()=>Date):WorkerStore{
    const {paths:{join},readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile}=files;
    const write=atomicWriter(renameLocalFile);
    const workers=join(root,'workers'),jobs=join(root,'jcl');
    const worker=(name:string)=>join(workers,id(name));
    const job=(name:string)=>join(jobs,id(name));
    const entryExists=async(path:string)=>{
        try{await lstat(path);return true;}catch(e){if(missing(e))return false;throw e;}
    };
    const duplicate=(name:string)=>Error('JCL already exists: '+name);
    // The hidden directory is the reservation and the staging area. Its name
    // also participates in sequence allocation until the atomic rename.
    async function reserveOffer(name:string):Promise<string|undefined>{
        const destination=job(name),temp=join(jobs,'.'+name);
        if(await entryExists(destination))return undefined;
        try{await mkdir(temp);}catch(e){if(exists(e))return undefined;throw e;}
        // The previous reservation could have published after the initial check.
        if(await entryExists(destination)){await rm(temp,{recursive:true,force:true});return undefined;}
        return temp;
    }
    async function publishOffer(jcl:Jcl,temp:string,writeBundle?: (destination:string)=>Promise<void>){
        const destination=job(jcl.sessionId);
        try{
            const needsBundle=jcl.sync==='full'||jcl.sync==='incremental';
            if(needsBundle!==!!writeBundle)throw Error('JCL bundle does not match transfer mode');
            if(writeBundle){
                const bundle=join(temp,'repository.bundle');
                await writeBundle(bundle);
                const stat=await lstat(bundle);
                if(!stat.isFile()||stat.size===0)throw Error('Expected non-empty Git bundle');
            }
            await writeFile(join(temp,'jcl.json'),JSON.stringify(jcl)+'\n',{flag:'wx'});
            try{await renameLocalFile(temp,destination);}catch(e){
                // Preserve the Windows duplicate-JCL fix: access denied is
                // a collision only when we can confirm the destination.
                const code=(e as NodeJS.ErrnoException)?.code;
                if(exists(e)||((code==='EPERM'||code==='EACCES')&&await entryExists(destination).catch(()=>false)))
                    throw duplicate(jcl.sessionId);
                throw e;
            }
        }finally{await rm(temp,{recursive:true,force:true});}
    }
    const readHeartbeat=async(name:string)=>heartbeat(await read(join(worker(name),'heartbeat.json')));
    const state=async(name:string)=>{
        const a=admission(await read(join(job(name),'acceptance.json')));
        const r=result(await read(join(job(name),'result.json')));
        return {...(a?{admission:a}:{}),...(r?{result:r}:{})};
    };
    const readJob=async(name:string)=>{
        const raw=await read(join(job(name),'jcl.json'));
        if(raw===undefined)return undefined;
        const jcl=parseJcl(raw);
        if(jcl.sessionId!==name)throw Error('JCL directory does not match session: '+name);
        return jcl;
    };
    const allJobs=async()=>{
        const list:Jcl[]=[];
        for(const entry of await readLocalDirectoryEntries(jobs)){
            if(entry.kind!=='directory'||!validId(entry.name))continue;
            const jcl=await readJob(entry.name);
            if(jcl)list.push(jcl);
        }
        return list;
    };
    return {
        async publish(reg,hb){
            const dir=worker(reg.id);
            // Cleanup can remove a stale registration concurrently. Recreate on
            // the next heartbeat (or retry if deletion interrupted publication).
            for(let retry=0;;retry++){
                try{
                    if(await read(join(dir,'worker.json'))===undefined){
                        const temp=join(workers,'.registration-'+randomUUID());
                        await mkdir(temp);
                        try{
                            await writeFile(join(temp,'worker.json'),JSON.stringify(reg)+'\n',{flag:'wx'});
                            await writeFile(join(temp,'heartbeat.json'),JSON.stringify(hb)+'\n',{flag:'wx'});
                            await renameLocalFile(temp,dir);
                            return;
                        }finally{await rm(temp,{recursive:true,force:true});}
                    }
                    await write(join(dir,'heartbeat.json'),hb);return;
                }catch(e){if(!missing(e)||retry>=2)throw e;}
            }
        },
        async workers(){
            const list:WorkerView[]=[];
            for(const entry of await readLocalDirectoryEntries(workers)){
                if(entry.kind!=='directory'||!validId(entry.name))continue;
                const reg=await read(join(worker(entry.name),'worker.json'));
                const hb=await readHeartbeat(entry.name);
                if(!hb||reg===undefined)continue;
                if(!object(reg)||reg.id!==entry.name||typeof reg.name!=='string')throw Error('Invalid worker registration: '+entry.name);
                list.push({registration:{id:entry.name,name:reg.name},heartbeat:hb});
            }
            return list;
        },
        async removeExpired(name,cutoff){
            const hb=await readHeartbeat(name);
            if(hb&&hb.timestamp<=cutoff)await rm(worker(name),{recursive:true,force:true});
        },
        unregister:name=>rm(worker(name),{recursive:true,force:true}),
        async requestStop(name){
            const directory=worker(name);
            if(!(await lstat(directory)).isDirectory())throw Error('Not a worker: '+name);
            // Idempotent request; no process ID or local kill is required.
            await write(join(directory,'stop.json'),{stop:true});
        },
        async stopRequested(name){return (await read(join(worker(name),'stop.json')))!==undefined;},
        async submit(raw,writeBundle){
            const jcl=parseJcl(raw),temp=await reserveOffer(jcl.sessionId);
            if(!temp)throw duplicate(jcl.sessionId);
            await publishOffer(jcl,temp,writeBundle);
        },
        async submitNew(raw,writeBundle){
            const prefix=clock().toISOString().slice(0,10)+'-';
            for(;;){
                const names=(await readLocalDirectoryEntries(jobs)).map(e=>e.name.replace(/^\./,''));
                const sessionId=prefix+nextSequenceNumber(prefix,names,/^$/);
                const jcl=parseJcl({...raw,sessionId});
                const temp=await reserveOffer(sessionId);
                if(!temp)continue;
                await publishOffer(jcl,temp,writeBundle);
                return jcl;
            }
        },
        async offers(workerId){
            const pending:Jcl[]=[];
            for(const jcl of await allJobs()){
                if(jcl.workerId===workerId&&!(await state(jcl.sessionId)).admission)pending.push(jcl);
            }
            return pending;
        },
        admit:async(name,a)=>{if((await state(name)).admission)throw Error('JCL already decided: '+name);await write(join(job(name),'acceptance.json'),a);},
        finish:async(name,r)=>{const s=await state(name);if(s.admission?.status!=='accepted'||s.result)throw Error('JCL is not an unfinished accepted job: '+name);await write(join(job(name),'result.json'),r);},
        state,job:readJob,jobs:allJobs,jobDirectory:job
    };
}
/** Resolve the shared root once at the native boundary. Configured relative
 * paths remain workspace-relative; the default is machine/user-local. */
export const workerCommunicationDirectory=(workspace:string,directory?:string)=>
    directory===undefined?join(homedir(),'.laoban','worker-communication'):resolve(workspace,directory);
export const nativeWorkerClock={now:()=>Date.now(),sleep:(ms:number)=>sleep(ms)};
export const newWorkerRegistration=(name?:string):WorkerRegistration=>{
    const id='worker-'+randomUUID();return {id,name:name??id};
};
export async function startLocalWorker(store:WorkerStore,reg:WorkerRegistration,timing:WorkerTiming,started:()=>void,execute?:JobExecutor,capabilities:WorkerCapabilities={}){
    let stopping=false;const stop=()=>{stopping=true;};
    process.on('SIGINT',stop);process.on('SIGTERM',stop);
    try{await runWorker(store,reg,timing,nativeWorkerClock,execute,()=>stopping,started,capabilities);}
    finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
}

export * from './repository-cache';

export * from './script-execution';
export * from './diagnostics';

export {acquireManagerOwnership} from './cache-lock';

export * from './worker-inspection';
export * from './worker-log-selection';
