import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,rm} from 'node:fs/promises';
import {join,delimiter,dirname} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import type {ManagerAccess} from './access';
import {validId,isLive} from '@laoban/worker';
import type {Machine} from './config';
import {readState,runDirectory} from './config';
import {releaseEntry} from './releases';
import {readJson,writeJson} from './files';
const generationPath=(m:Machine)=>join(runDirectory(m),'cache-generation.json');
async function cacheArguments(m:Machine):Promise<string[]>{
    const record=await readJson<{name:string}>(generationPath(m));
    if(!record)return [];
    if(!/^c[0-9a-f]{12}$/.test(record.name))throw Error('Invalid worker cache generation');
    return ['--cache-directory',join(runDirectory(m),record.name)];
}
/** Only a witnessed child exit permits rotation. Old checkouts and locks are
 * retained because descendants may still be using them. */
const readyPath=(m:Machine)=>join(runDirectory(m),'ready.json');
export async function recordWorkerExit(m:Machine,access:ManagerAccess,code:number,id:string):Promise<boolean>{
    const verified=(await readJson<{id:string}>(readyPath(m)))?.id===id;
    if(code!==0&&verified)await writeJson(generationPath(m),{name:'c'+randomUUID().replace(/-/g,'').slice(0,12)},access.rename);
    return verified;
}
interface Launch {readonly id:string;readonly version:string}
export const workerLaunchIdentity=async(m:Machine)=>(await launch(m))?.id;
const launchPath=(m:Machine)=>join(runDirectory(m),'launch.json');
async function launch(m:Machine):Promise<Launch|undefined>{
    const record=await readJson<Launch>(launchPath(m));
    if(record&&!validId(record.id))throw Error('Invalid worker launch record');
    return record;
}
export async function runWorkerRelease(m:Machine,access:ManagerAccess):Promise<number>{
    const {version}=await readState(m),entry=await releaseEntry(m,version);
    const previous=await launch(m);
    const record={id:'worker-'+randomUUID(),version};
    await mkdir(runDirectory(m),{recursive:true});
    await writeJson(launchPath(m),record,access.rename);
    let retainPrevious=!!previous;
    try{
        const cache=await cacheArguments(m);
        const code=await new Promise<number>((resolve,reject)=>{
            const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='path'));
            const inheritedPath=Object.entries(process.env).find(([key])=>key.toLowerCase()==='path')?.[1]??'';
            const path=[join(m.root,'tools','node_modules','.bin'),dirname(m.node),dirname(m.git),inheritedPath].join(delimiter);
            const child=spawn(m.node,[entry,'admin','worker','start','--name',m.name,'--config',m.workerConfig,'--registration-id',record.id,...cache],
                {cwd:m.root,stdio:'inherit',windowsHide:true,env:{...environment,PATH:path}});
            child.once('error',reject);child.once('exit',(code,signal)=>resolve(code??(signal?1:0)));
        });
        const verified=await recordWorkerExit(m,access,code,record.id);
        if(code===0||verified)retainPrevious=false;
        return code;
    }finally{if((await launch(m))?.id===record.id){
        if(retainPrevious&&previous)await writeJson(launchPath(m),previous,access.rename);
        else await rm(launchPath(m),{force:true});
    }}
}
export async function requestWorkerStop(m:Machine,access:ManagerAccess):Promise<void>{
    const startDeadline=Date.now()+30_000,deadline=Date.now()+30*60_000;
    // WinSW runs this command under the worker account; target only the
    // unique service launch, never an arbitrary registration with its name.
    let seen:Launch|undefined,lastError:string|undefined;
    for(;;){
        const record=await launch(m);
        if(record){
            seen=record;
            try{
                const store=await access.workerStore(m.communication);
                const view=(await store.workers()).find(w=>w.registration.id===record.id&&w.registration.name===m.name);
                if(view){await store.requestStop(record.id);return;}
            }catch(e){lastError=e instanceof Error?e.message:String(e);}
        }else if(seen)return;
        if(Date.now()>=(seen?deadline:startDeadline))throw Error('Worker launch has not acknowledged a graceful stop request'+(lastError?': '+lastError:''));
        await sleep(500);
    }
}
export async function awaitWorkerReady(m:Machine,access:ManagerAccess,version:string,previous?:string):Promise<void>{
    const deadline=Date.now()+60_000;
    let lastError:string|undefined;
    for(;;){
        const record=await launch(m);
        if(record?.version===version&&record.id!==previous){
            try{
                const store=await access.workerStore(m.communication);
                const view=(await store.workers()).find(w=>w.registration.id===record.id&&w.registration.name===m.name&&w.heartbeat.execution&&isLive(w.heartbeat,Date.now(),30_000));
                if(view&&view.heartbeat.status!=='stopping'){
                    await writeJson(readyPath(m),{id:record.id},access.rename);
                    return;
                }
            }catch(e){lastError=e instanceof Error?e.message:String(e);}
        }
        if(Date.now()>=deadline)throw Error('Worker did not register at version '+version+(lastError?': '+lastError:''));
        await sleep(500);
    }
}
