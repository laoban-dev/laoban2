import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {reportOutcome,runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {findWorkspaceRoot} from '@laoban/config-discovery';
import {loadRuntimeConfig} from '@laoban/runtime-config';
import type {InspectCommandServices} from '@laoban/command-inspect';
import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
import {localWorkerStore,newWorkerRegistration,startLocalWorker,nativeWorkerClock} from '@laoban/node-worker';
import {discoverWorkers} from '@laoban/worker';

export const nativeWorkerServices={workerStore:(root:string)=>localWorkerStore(root,{paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile}),workerRegistration:newWorkerRegistration,
    startWorker:startLocalWorker,workerClock:nativeWorkerClock};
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
        return {config,store:await s.workerStore(shared)};
    };
    registerCommand(cli,worker,{name:'start',description:'Run a worker in the foreground (Phase 1: communication only)',
        options:[...options,{flags:'--name <name>',description:'Display name for this worker'}],
        action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {config,store}=await scope(o),reg=s.workerRegistration(o.name);
            await s.startWorker(store,reg,config,()=>s.output('Worker '+reg.id+' registered (communication only)\n'));
        })});
    registerCommand(cli,worker,{name:'list',description:'List live workers and remove expired registrations',
        options:[...options,{flags:'--json',description:'Emit JSON'}],
        action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {config,store}=await scope(o);
            const views=await discoverWorkers(store,s.workerClock.now(),config.expiryMs);
            s.output(o.json?JSON.stringify(views,null,2)+'\n':views.length?views.map(v=>v.registration.id+'  '+v.registration.name+'  '+v.heartbeat.status+(v.heartbeat.sessionId?'  '+v.heartbeat.sessionId:'')).join('\n')+'\n':'No live workers\n');
        })});
    registerCommand(cli,worker,{name:'stop',description:'Request a worker stop after any accepted work finishes',
        arguments:[{syntax:'<worker-id>'}],options,
        action:async(args:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const {store}=await scope(o);await store.requestStop(args[0]);s.output('Stop requested: '+args[0]+'\n');
        })});
}
