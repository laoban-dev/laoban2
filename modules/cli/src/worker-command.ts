import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {reportOutcome,runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {findWorkspaceRoot,decodeDocument,isDocumentObject} from '@laoban/config-discovery';
import {loadRuntimeConfig} from '@laoban/runtime-config';
import type {EnvironmentWorkerSettings} from '@laoban/runtime-config';
import type {InspectCommandServices} from '@laoban/command-inspect';
import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
import {localWorkerStore,newWorkerRegistration,startLocalWorker,nativeWorkerClock,defaultWorkerWorkspace,openWorkerRepositoryCache,newWorkerSessionId} from '@laoban/node-worker';
import {awaitJob,discoverWorkers} from '@laoban/worker';
import type {Jcl,WorkerStore,WorkerRegistration} from '@laoban/worker';
import {workerGitHead,workerGitProjectConfig,planLocalWorkerBundle,initialiseWorkerRepository,checkoutWorkerRepository} from '@laoban/node-git';

export const nativeWorkerServices={workerStore:(root:string)=>localWorkerStore(root,{paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile}),workerRegistration:newWorkerRegistration,
    startWorker:async(store:WorkerStore,reg:WorkerRegistration,config:EnvironmentWorkerSettings,started:()=>void,workingDirectory:string)=>{
        const cache=await openWorkerRepositoryCache(workingDirectory,reg.name,{head:workerGitHead,initialise:initialiseWorkerRepository,checkout:checkoutWorkerRepository});
        try{await startLocalWorker(store,reg,config,started,cache.synchronize,{repositories:cache.inventory,accepts:jcl=>jcl.sync!==undefined});}
        finally{await cache.release();}
    },
    workerClock:nativeWorkerClock,defaultWorkerWorkspace,workerGitHead,workerGitProjectConfig,planLocalWorkerBundle,newWorkerSessionId};
export type WorkerCommandServices=typeof nativeWorkerServices & {readonly defaultWorkers:number};
type Services=WorkerCommandServices & Pick<InspectCommandServices,'configFiles'|'formats'|'cwd'|'output'|'error'>;
type Options={directory?:string;name?:string;json?:boolean};
export function registerWorkerCommands<C>(cli:CliTypeclass<C>,root:C,admin:C,s:Services):void{
    const worker=cli.command(admin,'worker');cli.description(worker,'Manage filesystem environment workers');
    const options=[{flags:'--directory <path>',description:'Start workspace discovery here'}];
    const scope=async(o:Options)=>{
        const directory=reportOutcome(await findWorkspaceRoot(s.configFiles,o.directory??s.cwd()),s.error);
        const config=reportOutcome(await loadRuntimeConfig(s.configFiles,directory,s.formats,s.defaultWorkers),s.error).workers;
        if(!config)throw Error('Configure workers.directory in .laoban/config.yaml');
        const shared=s.configFiles.paths.resolve(directory,config.directory);
        return {directory,config,store:await s.workerStore(shared)};
    };
    registerCommand(cli,worker,{name:'start',description:'Run a worker in the foreground (Git synchronisation only)',
        options:[...options,{flags:'--name <name>',description:'Display name for this worker'}],
        action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {directory,config,store}=await scope(o),reg=s.workerRegistration(o.name);
            const workingDirectory=config.workingDirectory?s.configFiles.paths.resolve(directory,config.workingDirectory):s.defaultWorkerWorkspace();
            await s.startWorker(store,reg,config,()=>s.output('Worker '+reg.id+' registered (Git synchronisation only)\n'),workingDirectory);
        })});
    registerCommand(cli,worker,{name:'list',description:'List live workers and remove expired registrations',
        options:[...options,{flags:'--json',description:'Emit JSON'}],
        action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {config,store}=await scope(o);
            const views=await discoverWorkers(store,s.workerClock.now(),config.expiryMs);
            s.output(o.json?JSON.stringify(views,null,2)+'\n':views.length?views.map(v=>v.registration.id+'  '+v.registration.name+'  '+v.heartbeat.status+(v.heartbeat.sessionId?'  '+v.heartbeat.sessionId:'')).join('\n')+'\n':'No live workers\n');
        })});
    registerCommand(cli,worker,{name:'sync',description:'Synchronise a worker to the developer repository’s committed HEAD (no command execution)',
        arguments:[{syntax:'<worker-id>'}],options,
        action:async(args:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {directory,config,store}=await scope(o);
            const sha=await s.workerGitHead(directory);
            const projectConfig=reportOutcome(decodeDocument(s.configFiles.paths,'.laoban/laoban.yaml',
                await s.workerGitProjectConfig(directory,sha),s.formats),s.error);
            if(!isDocumentObject(projectConfig)||typeof projectConfig.name!=='string'||!projectConfig.name.trim())
                throw Error('Expected explicit project name in .laoban/laoban.yaml');
            const project=projectConfig.name;
            const worker=(await discoverWorkers(store,s.workerClock.now(),config.expiryMs)).find(w=>w.registration.id===args[0]);
            if(!worker)throw Error('No live worker: '+args[0]);
            if(worker.heartbeat.status!=='idle')throw Error('Worker is not idle: '+args[0]);
            const advertised=worker.heartbeat.repositories;
            if(!advertised)throw Error('Worker does not support Git synchronisation: '+args[0]);
            const plan=await s.planLocalWorkerBundle(directory,sha,Object.hasOwn(advertised,project)?advertised[project]:undefined);
            const jcl:Jcl={sessionId:s.newWorkerSessionId(),workerId:args[0],project,sha,args:[],sync:plan.mode};
            await store.submit(jcl,plan.mode==='none'?undefined:plan.writeBundle);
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
