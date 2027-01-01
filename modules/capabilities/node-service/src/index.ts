import {makeErrorFromException,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ServiceManager,ServiceStatus} from '@laoban/service';
import {sameWindowsPath,stopTimeout} from './configuration';
import {deployment,prepareDeployment,readDeployment,readStoppedDeployment} from './deployment';
import type {Deployment,WinSwSettings} from './deployment';
import {nativeWinSwHost} from './host';
import type {WinSwCommand,WinSwHost} from './host';
export type {WinSwSettings} from './deployment';
export type {WinSwHost,WindowsService} from './host';
export type {WinSwAccount} from './configuration';

const commandTimeout=30_000;
const pollInterval=500;
async function outcome<T>(operation:string,id:string,f:()=>Promise<T>):Promise<ErrorsOr<T>>{
    try{return value(await f());}catch(e){return makeErrorFromException('WinSW '+operation+' '+id,e);}
}

/** Bundled WinSW 2.x deployment. The service's SCM executable must be ours;
 * a coincidentally matching service name is never sufficient authority. */
export function createWinSwServiceManager(settings:WinSwSettings,host:WinSwHost=nativeWinSwHost):ServiceManager{
    async function status(id:string,paths:Deployment,timeout=commandTimeout):Promise<ServiceStatus>{
        const service=await host.query(id,timeout);
        if(!service)return 'absent';
        const executable=service.pathName.replace(/^"([^"]+)"$/,'$1');
        if(!sameWindowsPath(executable,paths.executable))throw Error('Windows service ID belongs to another executable: '+id);
        return service.state;
    }
    function remaining(deadline:number):number{
        const ms=Math.ceil(deadline-host.now());
        if(ms<=0)throw Error('Timed out waiting for the requested service state; no force action was taken');
        return ms;
    }
    async function waitFor(id:string,paths:Deployment,target:ServiceStatus,deadline:number):Promise<void>{
        for(;;){
            const observed=await status(id,paths,remaining(deadline));
            if(observed===target)return;
            if(observed==='absent'&&target!=='absent')throw Error('Service disappeared while waiting for '+target);
            await host.sleep(Math.min(pollInterval,remaining(deadline)));
        }
    }
    async function command(paths:Deployment,action:WinSwCommand,deadline:number):Promise<void>{
        await host.command(paths.executable,action,remaining(deadline));
    }
    return {
        install:definition=>outcome('install',definition.id,async()=>{
            const paths=deployment(settings,definition.id);
            if(await status(definition.id,paths)!=='absent')throw Error('Service already installed');
            await prepareDeployment(settings,paths,definition);
            const deadline=host.now()+commandTimeout;
            await command(paths,'install',deadline);
            await waitFor(definition.id,paths,'stopped',deadline);
        }),
        status:id=>outcome('status',id,()=>status(id,deployment(settings,id))),
        start:id=>outcome('start',id,async()=>{
            const paths=deployment(settings,id),initial=await status(id,paths);
            if(initial==='absent'||initial==='stopping')throw Error('Cannot start service in state '+initial);
            await (initial==='stopped'?readStoppedDeployment(paths,id):readDeployment(paths,id));
            if(initial==='running')return;
            const deadline=host.now()+commandTimeout;
            if(initial==='stopped')await command(paths,'start',deadline);
            await waitFor(id,paths,'running',deadline);
        }),
        stop:id=>outcome('stop',id,async()=>{
            const paths=deployment(settings,id),initial=await status(id,paths);
            if(initial==='absent'||initial==='starting')throw Error('Cannot stop service in state '+initial);
            const {definition}=await (initial==='stopped'?readStoppedDeployment(paths,id):readDeployment(paths,id));
            if(initial==='stopped')return;
            const deadline=host.now()+stopTimeout(definition);
            // The explicit stoparguments mode asks WinSW to run the stop
            // executable and wait. Do not use its timed force-stop fallback.
            if(initial==='running')await command(paths,'stop',deadline);
            await waitFor(id,paths,'stopped',deadline);
        }),
        uninstall:id=>outcome('uninstall',id,async()=>{
            const paths=deployment(settings,id),initial=await status(id,paths);
            if(initial==='absent')return;
            if(initial!=='stopped')throw Error('Stop the service before uninstalling');
            await readStoppedDeployment(paths,id);
            const deadline=host.now()+commandTimeout;
            await command(paths,'uninstall',deadline);
            await waitFor(id,paths,'absent',deadline);
            // Retain config and wrapper logs as machine-local evidence.
        })
    };
}
