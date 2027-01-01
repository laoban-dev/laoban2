import {mkdir} from 'node:fs/promises';
import {requireElevation} from './elevation';
import {join} from 'node:path';
import {valueOrThrow} from '@laoban/errors';
import type {ManagerAccess} from './access';
import {lifecycle,validVersion} from '@laoban/manager';
import type {ServiceDefinition,ServiceManager} from '@laoban/service';
import type {Machine} from './config';
import {managerId,readState,saveState,statePath,workerId,runDirectory,localManagerKeys,localManagementDirectory} from './config';
import {readJson} from './files';
import {readAccessStatus} from './service-network';
import {stageRelease} from './releases';
import {requestManagers} from './client';
import {awaitWorkerReady,workerLaunchIdentity} from './worker';
export function machineServices(m:Machine,access:ManagerAccess){
    const directory=join(m.root,'services');
    return {worker:access.serviceManager({directory,wrapperExecutable:m.winsw,account:m.workerAccount}),
        manager:access.serviceManager({directory,wrapperExecutable:m.winsw,account:'LocalSystem'})};
}
export function workerLifecycle(m:Machine,access:ManagerAccess,services=machineServices(m,access).worker){
    return lifecycle({services,serviceId:workerId(m),readState:()=>readState(m),saveState:s=>saveState(m,s,access.rename),
        stage:v=>stageRelease(m,v,access.rename),launchIdentity:()=>workerLaunchIdentity(m),ready:(v,previous)=>awaitWorkerReady(m,access,v,previous)});
}
export function definition(m:Machine,manager:boolean):ServiceDefinition{
    const process=(command:string)=>({executable:m.node,args:[m.managerEntry,command,'--config',m.config],workingDirectory:m.root});
    return {id:manager?managerId(m):workerId(m),displayName:(manager?'Laoban manager ':'Laoban worker ')+m.name,
        process:process(manager?'run-manager':'run-worker'),gracefulStop:process(manager?'request-manager-stop':'request-worker-stop'),
        startup:manager?'automatic':'manual',...(manager?{restartOnFailure:{delayMs:30_000}}:{}),stopTimeoutMs:30*60_000};
}
async function install(services:ServiceManager,d:ServiceDefinition){
    if(valueOrThrow(await services.status(d.id))==='absent')valueOrThrow(await services.install(d));
}
/** Before first registration only, select the newer initial release. A
 * verified worker or pending lifecycle transaction belongs to its manager. */
async function retryInitialRelease(m:Machine,version:string,access:ManagerAccess,services:ReturnType<typeof machineServices>):Promise<void>{
    const state=await readState(m);
    const quiescent=(status:string)=>status==='absent'||status==='stopped';
    const incomplete=m.poolAccess==='windows'&&m.accessMode==='filesystem'&&state.desiredRunning&&!state.pending&&
        newerRelease(version,state.version)&&await readJson(join(runDirectory(m),'ready.json'))===undefined;
    const advance=incomplete&&quiescent(valueOrThrow(await services.manager.status(managerId(m))))&&
        quiescent(valueOrThrow(await services.worker.status(workerId(m))));
    await stageRelease(m,advance?version:state.version,access.rename);
    if(advance)await saveState(m,{...state,version},access.rename);
}
export async function installMachine(m:Machine,version:string,access:ManagerAccess):Promise<void>{
    await requireElevation(access);
    if(!validVersion(version))throw Error('Expected exact Laoban version');
    await mkdir(runDirectory(m),{recursive:true});
    const services=machineServices(m,access);
    if(await readJson(statePath(m))===undefined){await stageRelease(m,version,access.rename);await saveState(m,{version,desiredRunning:true},access.rename);}
    else await retryInitialRelease(m,version,access,services);
    await install(services.worker,definition(m,false));await install(services.manager,definition(m,true));
}
export async function startMachine(m:Machine,access:ManagerAccess):Promise<void>{
    await requireElevation(access);
    const services=machineServices(m,access);
    try{valueOrThrow(await services.manager.start(managerId(m)));}
    catch(e){
        const status=await readAccessStatus(m,true).catch(()=>undefined);
        if(status&&!status.ok)throw Error(status.message+' (service start failed)');
        throw e;
    }
}
export async function uninstallMachine(m:Machine,access:ManagerAccess):Promise<void>{
    await requireElevation(access);
    const services=machineServices(m,access);
    // First quiesce the independent manager so it cannot restart the worker.
    if(valueOrThrow(await services.manager.status(managerId(m)))!=='absent'){
        valueOrThrow(await services.manager.stop(managerId(m)));
        valueOrThrow(await services.manager.uninstall(managerId(m)));
    }
    if(valueOrThrow(await services.worker.status(workerId(m)))!=='absent'){
        valueOrThrow(await services.worker.stop(workerId(m)));
        valueOrThrow(await services.worker.uninstall(workerId(m)));
    }
}

export async function ensureMachineVersion(m:Machine,version:string,access:ManagerAccess,report:(message:string)=>void):Promise<void>{
    await requireElevation(access);
    if(m.poolAccess!=='windows'||!validVersion(version))throw Error('Expected managed pool and exact version');
    const state=await readState(m),keys=localManagerKeys(m);
    const request=(action:'update'|'start',target?:string)=>requestManagers(localManagementDirectory(m),action,m.name,false,target,keys.key,keys.evidenceKey,access.rename,r=>report(r.message));
    if(newerRelease(version,state.version))await request('update',version);
    await request('start');
}

export function newerRelease(candidate:string,current:string):boolean{
    const parts=(v:string)=>v.split('-')[0]!.split('.').map(Number);
    const a=parts(candidate),b=parts(current);
    for(let index=0;index<3;index++)if(a[index]!==b[index])return a[index]!>b[index]!;
    return current.includes('-')&&!candidate.includes('-');
}
