import {defaultPool,setupManagedWorker} from '@laoban/node-manager';
import {poolCommunicationDefault} from './worker-pool';
import {registerWorkerManagement} from './worker-management';
import {showWorkerLog} from './worker-log';
import {workerList} from './worker-diagnostics';
import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {reportOutcome,runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {findWorkspaceRoot,decodeDocument,isDocumentObject} from '@laoban/config-discovery';
import {loadRuntimeConfig} from '@laoban/runtime-config';
import type {EnvironmentWorkerSettings,RuntimeConfig} from '@laoban/runtime-config';
import type {InspectCommandServices} from '@laoban/command-inspect';
import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
import {localWorkerStore,observeLocalWorkerStore,newWorkerRegistration,startLocalWorker,nativeWorkerClock,workerCommunicationDirectory,defaultWorkerWorkspace,openWorkerRepositoryCache,executeWorkerScript} from '@laoban/node-worker';
import type {WorkerScriptLauncher} from '@laoban/node-worker';
import {awaitJob,discoverWorkers,validId} from '@laoban/worker';
import type {WorkerStore,WorkerRegistration} from '@laoban/worker';
import {localGitSnapshot,workerGitHead,workerGitProjectConfig,planLocalWorkerBundle,initialiseWorkerRepository,checkoutWorkerRepository} from '@laoban/node-git';

export const nativeWorkerServices={setupManagedWorker,discoverPool:()=>defaultPool(),workerStore:(root:string)=>localWorkerStore(root,{paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile}),observeWorkerStore:(root:string)=>observeLocalWorkerStore(root,{paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile}),workerRegistration:newWorkerRegistration,
    startWorker:async(store:WorkerStore,reg:WorkerRegistration,config:EnvironmentWorkerSettings,started:()=>void,workingDirectory:string|undefined,runtime:RuntimeConfig|undefined,launch:WorkerScriptLauncher)=>{
        const concurrency={localWorkers:runtime?.local.workers??1,
            ...(runtime?.pnpmWorkspaceConcurrency?{pnpmWorkspaceConcurrency:runtime.pnpmWorkspaceConcurrency}:{}),
            ...(runtime?.nodeTestConcurrency?{nodeTestConcurrency:runtime.nodeTestConcurrency}:{}),
            ...(runtime?.isolatedNodeTestConcurrency?{isolatedNodeTestConcurrency:runtime.isolatedNodeTestConcurrency}:{})};
        const cache=await openWorkerRepositoryCache(workingDirectory,reg.name,{head:workerGitHead,initialise:initialiseWorkerRepository,checkout:checkoutWorkerRepository});
        try{await startLocalWorker(store,reg,config,started,async(jcl,job)=>{
            if(!jcl.script)return cache.synchronize(jcl,job);
            const repo=await cache.prepare(jcl,job);
            try{return await executeWorkerScript(jcl,job,repo,{...concurrency,
                session:{...runtime?.session,metadata:true,result:true}},launch,workerGitHead,async()=>{
                    const git=await localGitSnapshot(repo);return git.kind==='repository'&&!git.dirty&&git.commitSha===jcl.sha;
                });}finally{await cache.refresh(jcl.project,repo);}
        },{repositories:cache.inventory,execution:true,concurrency,accepts:jcl=>jcl.sync!==undefined});}
        finally{await cache.release();}
    },
    workerClock:nativeWorkerClock,workerCommunicationDirectory,defaultWorkerWorkspace,workerGitHead,workerGitProjectConfig,planLocalWorkerBundle};
export type WorkerCommandServices=typeof nativeWorkerServices & {readonly defaultWorkers:number};
export async function workerShare(services:Pick<WorkerCommandServices,'workerCommunicationDirectory'|'discoverPool'>,directory:string,config:EnvironmentWorkerSettings){
    return services.workerCommunicationDirectory(directory,await poolCommunicationDefault(config.directory,services.discoverPool));
}
type Services=WorkerCommandServices & Pick<InspectCommandServices,'configFiles'|'formats'|'cwd'|'output'|'error'>;
function requireProjectName(config:unknown):string{
    if(!isDocumentObject(config)||typeof config.name!=='string'||!config.name.trim())
        throw Error('Expected explicit project name in .laoban/laoban.yaml');
    return config.name;
}
type Options={directory?:string;config?:string;name?:string;registrationId?:string;cacheDirectory?:string;json?:boolean;follow?:boolean;jcl?:string};
export function registerWorkerCommands<C>(cli:CliTypeclass<C>,root:C,admin:C,s:Services,launch:WorkerScriptLauncher):void{
    const worker=cli.command(admin,'worker');cli.description(worker,'Manage filesystem environment workers');
    registerCommand(cli,worker,{name:'setup',description:'Install and verify Windows services (Windows access managed separately; automatic startup without signing in)',
        options:[{flags:'--directory <path>',description:'Shared communication folder or host name (prompted once if unknown)'},
            {flags:'--access <name>',description:'Configure or repair Windows workgroup service accounts for a host-authorised access name'}],
        action:async(_args:[],o:{directory?:string;access?:string})=>s.setupManagedWorker(o.directory,s.output,s.error,o.access)});
    registerWorkerManagement(cli,worker,s.output,s.error,s.discoverPool);
    const options=[{flags:'--directory <path>',description:'Start workspace discovery here'},
        {flags:'--config <path>',description:'Explicit machine runtime configuration (no workspace discovery required)'}];
    const workspace=async(o:Options)=>reportOutcome(await findWorkspaceRoot(s.configFiles,o.directory??s.cwd()),s.error);
    const scope=async(o:Options)=>{
        const paths=s.configFiles.paths;
        const explicit=o.config===undefined?undefined:paths.resolve(s.cwd(),o.config);
        const directory=explicit===undefined?await workspace(o):paths.dirname(explicit);
        const runtime=reportOutcome(await loadRuntimeConfig(s.configFiles,directory,s.formats,s.defaultWorkers,explicit),s.error),config=runtime.workers;
        const shared=await workerShare(s,directory,config);
        return {directory,config,runtime,store:await s.workerStore(shared)};
    };
    registerCommand(cli,worker,{name:'start',description:'Run a worker in the foreground (Git synchronisation and scripts)',
        options:[...options,{flags:'--name <name>',description:'Persistent worker name (omit for an automatically named temporary worker)'},{flags:'--registration-id <id>',description:'Explicit unique service-launch registration ID'},{flags:'--cache-directory <path>',description:'Explicit managed worker cache generation'}],
        action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {directory,config,store,runtime}=await scope(o);
            if(o.registrationId!==undefined&&(!validId(o.registrationId)||!o.name))throw Error('A service registration requires a valid ID and explicit name');
            const reg=o.registrationId===undefined?s.workerRegistration(o.name):{id:o.registrationId,name:o.name!};
            if(o.cacheDirectory!==undefined&&!o.registrationId)throw Error('An explicit cache generation requires a service registration');
            const workingDirectory=o.cacheDirectory!==undefined?s.configFiles.paths.resolve(directory,o.cacheDirectory):o.name===undefined?undefined:
                config.workingDirectory?s.configFiles.paths.resolve(directory,config.workingDirectory):s.defaultWorkerWorkspace();
            const cacheKind=workingDirectory===undefined?'temporary':'persistent';
            await s.startWorker(store,reg,config,()=>s.output('Worker '+reg.name+' registered (ID: '+reg.id+'; '+cacheKind+' cache; Git synchronisation and scripts)\n'),workingDirectory,runtime,launch);
        })});
    registerCommand(cli,worker,{name:'list',description:'List live workers and remove expired registrations',
        options:[...options,{flags:'--json',description:'Emit JSON'}],
        action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {config,store}=await scope(o);
            s.output(await workerList(store,s.workerClock.now(),config.expiryMs,!!o.json));
        })});
    registerCommand(cli,worker,{name:'log',description:'Replay or follow a worker job console',
        arguments:[{syntax:'<worker>'}],options:[...options,
            {flags:'--follow',description:'Follow the selected job until it finishes'},
            {flags:'--jcl <id>',description:'Select a historical JCL explicitly'}],
        action:async(args:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {config,store}=await scope(o);
            await showWorkerLog(store,s.workerClock,config,args[0],o,s.output);
        })});
    registerCommand(cli,worker,{name:'sync',description:'Synchronise a worker to the developer repository’s committed HEAD (no command execution)',
        arguments:[{syntax:'<worker-id>'}],options,
        action:async(args:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {directory:configDirectory,config,store}=await scope(o);
            const directory=o.config===undefined?configDirectory:await workspace(o);
            const sha=await s.workerGitHead(directory);
            const projectConfig=reportOutcome(decodeDocument(s.configFiles.paths,'.laoban/laoban.yaml',
                await s.workerGitProjectConfig(directory,sha),s.formats),s.error);
            const project=requireProjectName(projectConfig);
            const worker=(await discoverWorkers(store,s.workerClock.now(),config.expiryMs)).find(w=>w.registration.id===args[0]);
            if(!worker)throw Error('No live worker: '+args[0]);
            if(worker.heartbeat.status!=='idle')throw Error('Worker is not idle: '+args[0]);
            const advertised=worker.heartbeat.repositories;
            if(!advertised)throw Error('Worker does not support Git synchronisation: '+args[0]);
            const plan=await s.planLocalWorkerBundle(directory,sha,Object.hasOwn(advertised,project)?advertised[project]:undefined);
            const jcl=await store.submitNew({workerId:args[0],workerName:worker.registration.name,project,sha,args:[],sync:plan.mode},
                plan.mode==='none'?undefined:plan.writeBundle);
            s.output('Synchronising '+project+' at '+sha+' ('+plan.mode+'; '+jcl.sessionId+')\n');
            const result=await awaitJob(store,jcl,s.workerClock,config,worker.heartbeat);
            if(result.status!=='succeeded')throw Error('Worker synchronisation '+result.status+': '+result.reason);
            s.output('Synchronised: '+sha+'\n');
        })});
    registerCommand(cli,worker,{name:'stop',description:'Request a worker stop after any accepted work finishes',
        arguments:[{syntax:'<worker-id>'}],options,
        action:async(args:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {store}=await scope(o);await store.requestStop(args[0]);s.output('Stop requested: '+args[0]+'\n');
        })});
}
