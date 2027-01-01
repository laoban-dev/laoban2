import {registerWorkerPool,registerPoolManagementCommand} from './worker-pool';
import type {DiscoverPool} from './worker-pool';
import type {CliTypeclass,CliArgumentValue,CommandDefinition} from '@laoban/cli-transport';
import {windowsAdministrator,setupWorker,loadMachine,machineConfigPath,localManagerKeys,localManagementDirectory,readAccessStatus,installMachine,startMachine,uninstallMachine,machineServices,managerId,workerId,readState,filesystemManagerStore,requestManagers,generateManagementKeys,evidenceCodec} from '@laoban/node-manager';
import {valueOrThrow} from '@laoban/errors';

import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
import {localWorkerStore,acquireManagerOwnership} from '@laoban/node-worker';
import {createWinSwServiceManager} from '@laoban/node-service';
import type {ManagerAccess} from '@laoban/node-manager';
const nativeAccess:ManagerAccess={rename:renameLocalFile,acquireOwnership:acquireManagerOwnership,workerStore:root=>localWorkerStore(root,{paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile}),serviceManager:createWinSwServiceManager};

type Options={config:string;management:string;version?:string;key:string;evidenceKey:string;all?:boolean;json?:boolean};
export function registerWorkerManagement<C>(cli:CliTypeclass<C>,worker:C,output:(text:string)=>void,error:(text:string)=>void,discoverPool:DiscoverPool):void{
    const registerCommand=<A extends readonly CliArgumentValue[],O extends object>(cli:CliTypeclass<C>,parent:C,spec:CommandDefinition<A,O>)=>
        registerPoolManagementCommand(cli,parent,spec,discoverPool);
    const access:ManagerAccess={...nativeAccess,administrator:windowsAdministrator,report:message=>output(message+'\n')};
    const config={flags:'--config <path>',description:'Manager machine JSON configuration',settings:{required:true}};
    const localConfig={...config,settings:{required:false},description:'Machine config (default: standard local installation)'};
    const management={flags:'--management <path>',description:'Trusted management communication directory',settings:{required:true}};
    const evidenceKey={flags:'--evidence-key <path>',description:'Trusted manager evidence public key',settings:{required:true}};
    const key={flags:'--key <path>',description:'Trusted management signing private key',settings:{required:true}};
    const report=(result:{worker:string;status:string;message:string})=>output(result.worker+' '+result.status+': '+result.message+'\n');
    registerCommand(cli,worker,{name:'setup-service',description:'Low-level: install a managed Windows service worker',
        options:[{flags:'--directory <path>',description:'Worker communication UNC share',settings:{required:true}},
            {flags:'--name <name>',description:'Worker name (default: computer name)'},
            {flags:'--smb-user <user>',description:'Restricted SMB account; prompt for password securely'},
            {flags:'--winsw-path <path>',description:'Optional trusted local WinSW executable'}],
        action:async(_args:[],o:{directory?:string;name?:string;smbUser?:string;winSwPath?:string})=>setupWorker(o,output,error)});
    registerCommand(cli,worker,{name:'install-service',description:'Low-level: install local worker and manager services (use worker setup for ordinary service workers)',options:[config,{flags:'--version <version>',description:'Exact initial Laoban version',settings:{required:true}}],
        action:async(_args:[],o:Options)=>installMachine(await loadMachine(o.config),o.version!,access)});
    registerCommand(cli,worker,{name:'uninstall-service',description:'Low-level: drain and uninstall both local services',options:[localConfig],
        action:async(_args:[],o:Options)=>uninstallMachine(await loadMachine(machineConfigPath(o.config)),access)});
    registerCommand(cli,worker,{name:'service-status',description:'Low-level: inspect local service states and installed version',options:[localConfig],
        action:async(_args:[],o:Options)=>{
            const m=await loadMachine(machineConfigPath(o.config)),services=machineServices(m,access);
            output(JSON.stringify({manager:valueOrThrow(await services.manager.status(managerId(m))),worker:valueOrThrow(await services.worker.status(workerId(m))),state:await readState(m),...(m.poolAccess==='windows'?{access:{manager:await readAccessStatus(m,true),worker:await readAccessStatus(m,false)}}:{})},null,2)+'\n');
        }});
    for(const action of ['start','stop','restart'] as const)registerCommand(cli,worker,{name:action+'-service',description:'Low-level: '+action+' a local managed worker (use worker manager commands for normal control)',options:[localConfig,{...key,settings:{required:false}},{...evidenceKey,settings:{required:false}}],
        action:async(_args:[],o:Options)=>{
            const m=await loadMachine(machineConfigPath(o.config));
            const credentials=localManagerKeys(m,o.key,o.evidenceKey);
            const management=m.poolAccess==='windows'?localManagementDirectory(m):m.management;
            if(action==='start'){
                await startMachine(m,access);
                // Allow a freshly started manager to publish its first heartbeat.
                for(let i=0;i<20;i++){
                    if((await filesystemManagerStore(management,access.rename,await evidenceCodec(credentials.evidenceKey)).managers()).some(v=>v.heartbeat.name===m.name&&Date.now()-v.heartbeat.timestamp<10_000))break;
                    await new Promise(resolve=>setTimeout(resolve,500));
                }
            }
            await requestManagers(management,action,m.name,false,undefined,credentials.key,credentials.evidenceKey,access.rename,report);
        }});
    registerWorkerPool(cli,worker,output);
    const manager=cli.command(worker,'manager');cli.description(manager,'Control worker managers through the trusted filesystem pool');
    registerCommand(cli,manager,{name:'keygen',description:'Generate an Ed25519 management signing keypair',options:[{flags:'--private-key <path>',description:'Private key output',settings:{required:true}},{flags:'--public-key <path>',description:'Public key output',settings:{required:true}}],
        action:async(_args:[],o:{privateKey:string;publicKey:string})=>generateManagementKeys(o.privateKey,o.publicKey)});
    registerCommand(cli,manager,{name:'list',description:'List manager heartbeats and latest machine metrics',options:[management,evidenceKey,{flags:'--json',description:'Emit JSON'}],
        action:async(_args:[],o:Options)=>{
            const issues:string[]=[];
            const views=await filesystemManagerStore(o.management,access.rename,await evidenceCodec(o.evidenceKey),issue=>issues.push(issue)).managers(),now=Date.now();
            for(const issue of issues)error('Warning: '+issue+'\n');
            if(o.json){output(JSON.stringify(views,null,2)+'\n');return;}
            for(const {heartbeat:h,metrics:m} of views){
                const age=Math.max(0,Math.floor((now-h.timestamp)/1000));
                output(h.name+'  '+(age>=30?'expired':'online')+'  manager '+h.managerVersion+'  heartbeat '+age+'s ago'+(h.activeRequest?'  request '+h.activeRequest:'')+'\n');
                if(m)output('  '+m.workerStatus+'  Laoban '+m.version+'  CPU '+m.cpuPercent.toFixed(0)+'%  memory free '+Math.round(m.freeMemory/1024**2)+' MiB  disk free '+Math.round(m.freeDisk/1024**3)+' GiB  metrics '+Math.max(0,Math.floor((now-m.timestamp)/1000))+'s ago'+(now-m.timestamp>120_000?' (stale)':'')+'\n');
                if(h.lastError)output('  Error: '+h.lastError+'\n');
            }
        }});
    registerCommand(cli,manager,{name:'diagnostics',description:'Inspect signed manager snapshots without submitting a request',arguments:[{syntax:'[name]'}],
        options:[management,evidenceKey,{flags:'--key <path>',description:'Deprecated; read-only diagnostics do not require a signing key'},{flags:'--all',description:'Inspect all managers'}],
        action:async(args:[string?],o:Options)=>{
            if(!!o.all===!!args[0])throw Error('Choose one manager name or --all');
            const issues:string[]=[];
            const views=await filesystemManagerStore(o.management,access.rename,await evidenceCodec(o.evidenceKey),issue=>issues.push(issue)).managers();
            const selected=o.all?views:views.filter(v=>v.heartbeat.name===args[0]);
            output(JSON.stringify({managers:selected,issues,observedAt:Date.now()},null,2)+'\n');
            if(!selected.length)throw Error('No matching authenticated manager evidence');
        }});
    for(const action of ['start','stop','restart','update'] as const)registerCommand(cli,manager,{
        name:action,description:action+' one manager or a fleet sequentially',arguments:[{syntax:'[name]'}],
        options:[management,key,evidenceKey,{flags:'--all',description:'Process all registered managers in order'},
            ...(action==='update'?[{flags:'--version <version>',description:'Exact Laoban release version',settings:{required:true}}]:[])],
        action:async(args:[string?],o:Options)=>requestManagers(o.management,action,args[0],!!o.all,o.version,o.key,o.evidenceKey,access.rename,report)});
}
