import {mkdir} from 'node:fs/promises';
import {requireElevation} from './elevation';
import {join} from 'node:path';
import {valueOrThrow} from '@laoban/errors';
import type {ManagerAccess} from './access';
import {lifecycle,validVersion} from '@laoban/manager';
import type {ServiceDefinition,ServiceManager} from '@laoban/service';
import type {Machine} from './config';
import {managerId,readState,saveState,statePath,workerId,runDirectory} from './config';
import {readJson} from './files';
import {stageRelease} from './releases';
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
export async function installMachine(m:Machine,version:string,access:ManagerAccess):Promise<void>{
    await requireElevation(access);
    if(!validVersion(version))throw Error('Expected exact Laoban version');
    await mkdir(runDirectory(m),{recursive:true});
    if(await readJson(statePath(m))===undefined){await stageRelease(m,version,access.rename);await saveState(m,{version,desiredRunning:true},access.rename);}
    else await stageRelease(m,(await readState(m)).version,access.rename); // verify or repair the selected release, never overwrite the pointer
    const services=machineServices(m,access);
    await install(services.worker,definition(m,false));await install(services.manager,definition(m,true));
}
export async function startMachine(m:Machine,access:ManagerAccess):Promise<void>{
    await requireElevation(access);
    const services=machineServices(m,access);
    valueOrThrow(await services.manager.start(managerId(m)));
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
