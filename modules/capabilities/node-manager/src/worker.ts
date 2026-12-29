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
    const record={id:'worker-'+randomUUID(),version};
    await mkdir(runDirectory(m),{recursive:true});
    await writeJson(launchPath(m),record,access.rename);
    try{
        return await new Promise<number>((resolve,reject)=>{
            const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='path'));
            const inheritedPath=Object.entries(process.env).find(([key])=>key.toLowerCase()==='path')?.[1]??'';
            const path=[join(m.root,'tools','node_modules','.bin'),dirname(m.node),dirname(m.git),inheritedPath].join(delimiter);
            const child=spawn(m.node,[entry,'admin','worker','start','--name',m.name,'--config',m.workerConfig,'--registration-id',record.id],
                {cwd:m.root,stdio:'inherit',windowsHide:true,env:{...environment,PATH:path}});
            child.once('error',reject);child.once('exit',(code,signal)=>resolve(code??(signal?1:0)));
        });
    }finally{if((await launch(m))?.id===record.id)await rm(launchPath(m),{force:true});}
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
    for(;;){
        const record=await launch(m);
        if(record?.version===version&&record.id!==previous){
            const store=await access.workerStore(m.communication);
            const view=(await store.workers()).find(w=>w.registration.id===record.id&&w.registration.name===m.name&&w.heartbeat.execution&&isLive(w.heartbeat,Date.now(),30_000));
            if(view&&view.heartbeat.status!=='stopping')return;
        }
        if(Date.now()>=deadline)throw Error('Worker did not register at version '+version);
        await sleep(500);
    }
}
