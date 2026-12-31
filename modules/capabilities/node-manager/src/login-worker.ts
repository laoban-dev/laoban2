import {mkdir} from 'node:fs/promises';
import {hostname,homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {isLive,validId} from '@laoban/worker';
import type {WorkerClock,WorkerStore,WorkerView} from '@laoban/worker';
import {readJson,writeLocalOnce} from './files';
import {probeWorkerDirectory} from './service-network';
import {windowsLoginWorker} from './login-task';
import type {EnsureLoginWorker} from './login-task';

export interface LoginWorkerEnvironment {
    readonly config:string;
    readonly name:string;
    readonly executable:string;
    readonly args:readonly string[];
    readonly cwd:string;
    readonly prompt:()=>Promise<string>;
    readonly probe:(directory:string)=>Promise<void>;
    readonly task:EnsureLoginWorker;
    readonly clock:WorkerClock;
}

export function communicationPath(value:string):string{
    const path=value.trim();
    if(/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(path))return '\\\\'+path+'\\worker-communication';
    if(/^[A-Za-z]:[\\/]/.test(path)||/^\\\\[^\\/]+\\[^\\/]+/.test(path))return path;
    throw Error('Enter a computer name or an absolute communication directory (such as \\\\HOST\\worker-communication)');
}
async function askDirectory():Promise<string>{
    if(!process.stdin.isTTY)throw Error('No communication directory configured; run setup interactively or use --directory');
    const reader=createInterface({input:process.stdin,output:process.stdout});
    try{return await reader.question('Development PC name or shared communication directory: ');}
    finally{reader.close();}
}
function nativeEnvironment():LoginWorkerEnvironment{
    if(process.platform!=='win32')throw Error('Automatic worker setup requires Windows; use admin worker start for foreground execution');
    const entry=resolve(process.argv[1]!);
    return {config:join(homedir(),'.laoban','login-worker.json'),name:hostname(),executable:process.execPath,
        args:[...process.execArgv,entry],cwd:dirname(entry),prompt:askDirectory,
        probe:probeWorkerDirectory,task:windowsLoginWorker(),clock:{now:Date.now,sleep:ms=>sleep(ms)}};
}
const live=(view:WorkerView,name:string,now:number)=>view.registration.name===name&&isLive(view.heartbeat,now,30_000);
async function awaitHeartbeat(store:Pick<WorkerStore,'workers'>,name:string,before:readonly WorkerView[],clock:WorkerClock):Promise<WorkerView>{
    const deadline=clock.now()+60_000;
    while(clock.now()<deadline){
        const current=(await store.workers()).find(view=>live(view,name,clock.now())&&view.heartbeat.execution&&
            view.heartbeat.status!=='stopping'&&view.heartbeat.timestamp>(before.find(v=>v.registration.id===view.registration.id)?.heartbeat.timestamp??-Infinity));
        if(current)return current;
        await clock.sleep(500);
    }
    throw Error('No fresh execution heartbeat from '+name+'. Check the worker startup log and Windows Task Scheduler, then retry setup.');
}
interface SavedConfig {workers?:{directory?:string}}
async function selectedDirectory(requested:string|undefined,previous:SavedConfig|undefined,defaultDirectory:()=>Promise<string|undefined>,prompt:()=>Promise<string>):Promise<string>{
    const saved=previous?.workers?.directory;
    if(previous&&typeof saved!=='string')throw Error('Invalid saved worker configuration; inspect the login-worker.json file');
    const directory=communicationPath(requested??saved??await defaultDirectory()??await prompt());
    if(saved!==undefined&&directory!==saved)throw Error('A different communication directory is already configured. Stop the worker, edit login-worker.json, then rerun setup.');
    return directory;
}
/** Compose the ordinary foreground worker with an OS logon task and verify the
 * existing execution heartbeat. No new registration, protocol or credentials. */
export async function setupLoginWorker(requested:string|undefined,defaultDirectory:()=>Promise<string|undefined>,
                                       workerStore:(directory:string)=>Promise<Pick<WorkerStore,'workers'>>,
                                       report:(message:string)=>void,env=nativeEnvironment()):Promise<void>{
    if(!validId(env.name))throw Error('Computer name is not a valid worker name: '+env.name);
    const previous=await readJson<SavedConfig>(env.config);
    const directory=await selectedDirectory(requested,previous,defaultDirectory,env.prompt);
    report('Checking read/write access to '+directory+' using your Windows account\n');
    try{await env.probe(directory);}
    catch(e){throw Error('Cannot access '+directory+'. Open the share in File Explorer and resolve Windows access first: '+String(e));}
    const store=await workerStore(directory),before=await store.workers();
    await mkdir(dirname(env.config),{recursive:true});
    if(!previous)await writeLocalOnce(env.config,{workers:{directory}});
    const log=join(dirname(env.config),'login-worker.log');
    report('Worker '+env.name+' will start at Windows sign-in. Startup log: '+log+'\n');
    await env.task({executable:env.executable,args:[...env.args,'admin','worker','start','--name',env.name,'--config',env.config],cwd:env.cwd,log},
        !before.some(view=>live(view,env.name,env.clock.now())));
    const ready=await awaitHeartbeat(store,env.name,before,env.clock);
    report('Worker '+env.name+' registered (ID: '+ready.registration.id+')\n');
}
