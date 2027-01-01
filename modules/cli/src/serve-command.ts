import {projectHealthQuery} from './health-inspection';
import {releaseInspectionQueries} from './release-inspection';
import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {readProjectMetadata,projectOverviewQuery} from '@laoban/module-discovery';
import type {GitSnapshot} from '@laoban/module-discovery';
import {loadRuntimeConfig,validServePort} from '@laoban/runtime-config';
import {valueOrThrow} from '@laoban/errors';
import type {WorkbenchRequest} from '@laoban/gui';
import type {CommandServices} from './commands';
import {workerShare} from './worker-command';
import {inspectWorkerPool,inspectWorkerConsole} from '@laoban/node-worker';
import {sessionInspectionQueries} from '@laoban/session';
import {readSessionLogTail} from '@laoban/node-session';
import {deliveryInspectionQuery} from '@laoban/command-patch';
import type {PatchServices} from '@laoban/command-patch';

type Options={directory?:string;port?:string;open?:boolean};
type Services=PatchServices & Pick<CommandServices,'releaseAccess'|'configFiles'|'formats'|'cwd'|'defaultWorkers'|'gitSnapshot'|'output'|'error'|'serveWorkbench'|'workerCommunicationDirectory'|'discoverPool'|'observeWorkerStore'|'workerClock'|'sessionData'|'observationSource'|'logPaths'|'cleanup'>;
const unavailable=async():Promise<GitSnapshot>=>({kind:'unavailable',reason:'Git snapshot unavailable'});

export async function serveRequest(services:Services,options:Options):Promise<WorkbenchRequest>{
    const {configFiles:files,formats}=services;
    const project=await readProjectMetadata(files,options.directory??services.cwd(),formats);
    if(project.kind!=='project')throw Error(project.reason);
    const root=project.identity.directory;
    const runtime=valueOrThrow(await loadRuntimeConfig(files,root,formats,services.defaultWorkers));
    const port=options.port===undefined?runtime.serve.port:Number(options.port);
    if(!validServePort(port)||options.port!==undefined&&!/^\d+$/.test(options.port))throw Error('--port must be an integer from 1 to 65535');
    const git=services.gitSnapshot??unavailable;
    const overview=projectOverviewQuery(files,root,formats,git);
    const workerStore=async()=>{
        const settings=valueOrThrow(await loadRuntimeConfig(files,root,formats,services.defaultWorkers)).workers;
        const store=services.observeWorkerStore(await workerShare(services,root,settings));
        return {store,settings};
    };
    const workers={
        pool:async()=>{const {store,settings}=await workerStore();return inspectWorkerPool(store,services.workerClock.now(),settings.expiryMs);},
        log:async(id:string,jcl?:string)=>{const {store}=await workerStore();return inspectWorkerConsole(store,id,jcl);}
    };
    const sessions=sessionInspectionQueries({configFiles:files,list:directory=>services.cleanup.list(directory),sessionData:services.sessionData,
        observationSource:services.observationSource,logPaths:services.logPaths,readTail:readSessionLogTail},root);
    return {workers,sessions,health:projectHealthQuery(services,root),releases:releaseInspectionQueries(services,root),deliveries:deliveryInspectionQuery(services,root,services.releaseAccess),port,open:options.open!==false,overview,git,output:services.output,error:services.error};
}
export function registerServeCommand<C>(cli:CliTypeclass<C>,root:C,services:Services):void{
    registerCommand(cli,root,{name:'serve',description:'Open the local read-only engineering workbench',
        options:[{flags:'--directory <directory>',description:'Start workspace discovery here'},
            {flags:'--port <port>',description:'Override the configured port'},
            {flags:'--no-open',description:'Do not open the browser'}],
        action:async(_args:[],options:Options)=>services.serveWorkbench(await serveRequest(services,options))});
}
