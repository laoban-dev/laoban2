import {mkdir,readFile,writeFile,rm,lstat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import type {PathOperations,ReadDirectoryEntries,RenameFile} from '@laoban/filesystem';
import {parseJcl,validId,validSha,runWorker} from '@laoban/worker';
import type {Admission,Heartbeat,Jcl,JobResult,WorkerRegistration,WorkerStore,WorkerTiming,WorkerView,JobExecutor,WorkerCapabilities} from '@laoban/worker';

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
function heartbeat(raw:unknown):Heartbeat|undefined {
    if(raw===undefined)return undefined;
    if(!object(raw)||typeof raw.timestamp!=='number'||!Number.isFinite(raw.timestamp)||
        (raw.status!=='idle'&&raw.status!=='busy'&&raw.status!=='stopping')||
        (raw.sessionId!==undefined&&!validId(raw.sessionId))||(raw.status==='busy'&&raw.sessionId===undefined))
        throw Error('Invalid worker heartbeat');
    const repositories=raw.repositories;
    if(repositories!==undefined&&(!object(repositories)||!Object.entries(repositories).every(([key,sha])=>key.trim()&&validSha(sha))))
        throw Error('Invalid worker repository inventory');
    return {timestamp:raw.timestamp,status:raw.status,...(typeof raw.sessionId==='string'?{sessionId:raw.sessionId}:{}),...(repositories===undefined?{}:{repositories:repositories as Record<string,string>})};
}
function admission(raw:unknown):Admission|undefined {
    if(raw===undefined)return undefined;
    if(object(raw)&&raw.status==='accepted')return {status:'accepted'};
    if(object(raw)&&raw.status==='rejected'&&typeof raw.reason==='string')return {status:'rejected',reason:raw.reason};
    throw Error('Invalid JCL admission');
}
function result(raw:unknown):JobResult|undefined {
    if(raw===undefined)return undefined;
    if(object(raw)&&raw.status==='succeeded')return {status:'succeeded'};
    if(object(raw)&&raw.status==='failed'&&typeof raw.reason==='string')return {status:'failed',reason:raw.reason};
    throw Error('Invalid JCL result');
}
/** Trusted filesystem adapter. No paths from project names or command arguments.
 * Each published JCL is installed as a nonempty directory in one rename. */
export interface WorkerFilesystem {readonly paths:PathOperations;readonly readDirectoryEntries:ReadDirectoryEntries;readonly rename:RenameFile}
export async function localWorkerStore(root:string,files:WorkerFilesystem):Promise<WorkerStore>{
    const {paths:{join},readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile}=files;
    const write=atomicWriter(renameLocalFile);
    const workers=join(root,'workers'),jobs=join(root,'jcl');
    await mkdir(workers,{recursive:true});await mkdir(jobs,{recursive:true});
    const worker=(name:string)=>join(workers,id(name));
    const job=(name:string)=>join(jobs,id(name));
    const readHeartbeat=async(name:string)=>heartbeat(await read(join(worker(name),'heartbeat.json')));
    const state=async(name:string)=>{
        const a=admission(await read(join(job(name),'acceptance.json')));
        const r=result(await read(join(job(name),'result.json')));
        return {...(a?{admission:a}:{}),...(r?{result:r}:{})};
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
            const jcl=parseJcl(raw),destination=job(jcl.sessionId),temp=join(jobs,'.offer-'+randomUUID());
            const needsBundle=jcl.sync==='full'||jcl.sync==='incremental';
            if(needsBundle!==!!writeBundle)throw Error('JCL bundle does not match transfer mode');
            await mkdir(temp);
            try{
                if(writeBundle){
                    const bundle=join(temp,'repository.bundle');
                    await writeBundle(bundle);
                    const stat=await lstat(bundle);
                    if(!stat.isFile()||stat.size===0)throw Error('Expected non-empty Git bundle');
                }
                await writeFile(join(temp,'jcl.json'),JSON.stringify(jcl)+'\n',{flag:'wx'});
                try{await renameLocalFile(temp,destination);}catch(e){
                    // Windows can report access denied for an existing destination
                    // directory, not EEXIST or ENOTEMPTY. Confirm the collision
                    // after the atomic rename fails; otherwise preserve the error.
                    const code=(e as NodeJS.ErrnoException)?.code;
                    const accessDenied=code==='EPERM'||code==='EACCES';
                    if(exists(e)||(accessDenied&&await lstat(destination).then(()=>true,()=>false)))
                        throw Error('JCL already exists: '+jcl.sessionId);
                    throw e;
                }
            }finally{await rm(temp,{recursive:true,force:true});}
        },
        async offers(workerId){
            const pending:Jcl[]=[];
            for(const entry of await readLocalDirectoryEntries(jobs)){
                if(entry.kind!=='directory'||!validId(entry.name))continue;
                const raw=await read(join(job(entry.name),'jcl.json'));
                if(raw===undefined)continue;
                const jcl=parseJcl(raw);
                if(jcl.sessionId!==entry.name)throw Error('JCL directory does not match session: '+entry.name);
                if(jcl.workerId===workerId&&!(await state(jcl.sessionId)).admission)pending.push(jcl);
            }
            return pending;
        },
        admit:async(name,a)=>{if((await state(name)).admission)throw Error('JCL already decided: '+name);await write(join(job(name),'acceptance.json'),a);},
        finish:async(name,r)=>{const s=await state(name);if(s.admission?.status!=='accepted'||s.result)throw Error('JCL is not an unfinished accepted job: '+name);await write(join(job(name),'result.json'),r);},
        state,jobDirectory:job
    };
}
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

export const newWorkerSessionId=()=> 'session-'+randomUUID();
export * from './repository-cache';
