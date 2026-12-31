import type {CliTypeclass,CliArgumentValue,CommandDefinition} from '@laoban/cli-transport';
import {registerCommand} from '@laoban/cli-transport';
import {poolRelease,resolvePoolRelease,poolBootstrapPath,enrolPoolWorker,initPool,nativePoolOptions,poolStatus,removePool} from '@laoban/node-manager';
import type {Pool} from '@laoban/node-manager';
export type DiscoverPool=()=>Promise<Pool|undefined>;
type EnrollmentOptions={laobanVersion?:string;managerVersion?:string;winswSha256?:string;bootstrap?:string};
const releaseOptions=[
    {flags:'--laoban-version <version>',description:'Exact published Laoban version'},
    {flags:'--manager-version <version>',description:'Exact published manager version'},
    {flags:'--winsw-sha256 <digest>',description:'Override with independently verified legacy WinSW 2.12 SHA256'}];
export function registerWorkerPool<C>(cli:CliTypeclass<C>,worker:C,output:(s:string)=>void):void{
    const nativePoolOptions=()=>reportedPoolOptions(output);
    const pool=cli.command(worker,'pool');cli.description(pool,'Provision and inspect the local Windows worker pool');
    registerCommand(cli,pool,{name:'init',description:'Create protected signing keys, SMB shares and private-network firewall rule',
        options:releaseOptions,action:async(_args:[],o:EnrollmentOptions)=>{const options={...nativePoolOptions(),report:(message:string)=>output(message+'\n')};
            const release=await resolvePoolRelease(o,await poolRelease(options.root));
            output('Worker releases: Laoban '+release.laobanVersion+', manager '+release.managerVersion+', WinSW '+(release.winSwVersion??'2.12.0')+'\n');
            const p=await initPool(options,release);output('Worker pool ready: '+p.communication.unc+' and '+p.management.unc+'\n');}});
    registerCommand(cli,pool,{name:'status',description:'Inspect local pool shares, signing keys, firewall and enrolments',
        action:async()=>{output(JSON.stringify(await poolStatus(nativePoolOptions()),null,2)+'\n');}});
    registerCommand(cli,pool,{name:'enrol',description:'Create a protected installation directory for a worker',
        arguments:[{syntax:'<name>'}],options:[...releaseOptions,
            {flags:'--bootstrap <path>',description:'Bootstrap script override'}],
        action:async(args:[string],o:EnrollmentOptions)=>{
            const pool=nativePoolOptions(),previous=await poolRelease(pool.root);
            if(!previous&&!o.laobanVersion&&!o.managerVersion&&!o.winswSha256)throw Error('Run laoban admin worker pool init to select and pin releases first');
            const release=await resolvePoolRelease(o,previous);
            const dir=await enrolPoolWorker(pool,args[0],{...release,bootstrap:o.bootstrap??await poolBootstrapPath()});
            output('Protected enrolment: '+dir+'\nTransfer the directory privately. On the worker PC in elevated PowerShell:\n.\\install-laoban.ps1\nlaoban admin worker setup\n');
        }});
    registerCommand(cli,pool,{name:'remove',description:'Remove owned shares and firewall rule; disable enrolment accounts; retain all evidence and keys',
        options:[{flags:'--confirm',description:'Confirm all workers have been stopped and uninstalled'}],
        action:async(_args:[],o:{confirm?:boolean})=>{
            if(!o.confirm)throw Error('Stop and uninstall all workers first; use --confirm to remove pool network access');
            await removePool(nativePoolOptions());output('Pool network access removed; local evidence and keys retained.\n');
        }});
}
export async function poolManagementDefaults(o:{management?:string;key?:string;evidenceKey?:string},mutating:boolean,discoverPool:DiscoverPool){
    if(o.management&&o.evidenceKey&&(!mutating||o.key))return {management:o.management,evidenceKey:o.evidenceKey,key:o.key??''};
    const p=await discoverPool();
    const management=o.management??p?.management.directory;
    const ownPool=!!p&&(!o.management||o.management===p.management.directory||o.management===p.management.unc);
    const evidenceKey=o.evidenceKey??(ownPool?p.keys.evidencePublic:undefined);
    const key=o.key??(ownPool?p.keys.control:undefined);
    if(!management)throw Error('Missing --management (or initialize the local worker pool)');
    if(!evidenceKey)throw Error('Missing --evidence-key for explicit management directory');
    if(mutating&&!key)throw Error('Missing --key for explicit management directory');
    return {management,evidenceKey,key:key??''};
}
export async function poolCommunicationDefault(directory:string|undefined,discoverPool:DiscoverPool):Promise<string|undefined>{
    return directory??(await discoverPool())?.communication.directory;
}


/** Adapt only commands declaring the pool management directory. The ordinary
 * CLI transport still owns registration and the existing actions receive
 * resolved credentials. Local machine commands keep their required options. */
export function registerPoolManagementCommand<C,A extends readonly CliArgumentValue[],O extends object>(
    cli:CliTypeclass<C>,parent:C,spec:CommandDefinition<A,O>,discoverPool:DiscoverPool):C{
    if(!spec.options?.some(o=>o.flags==='--management <path>'))return registerCommand(cli,parent,spec);
    const names=['--management <path>','--evidence-key <path>','--key <path>'];
    const mutating=spec.options.some(o=>o.flags==='--key <path>'&&o.settings?.required);
    const options=spec.options.map(o=>names.includes(o.flags)?
        {...o,description:o.description+' (default: local pool)',settings:{...o.settings,required:false}}:o);
    return registerCommand(cli,parent,{...spec,options,action:async(args:A,o:O)=>{
        const defaults=await poolManagementDefaults(o,mutating,discoverPool);
        await spec.action(args,{...o,...defaults});
    }});
}

const reportedPoolOptions=(output:(s:string)=>void)=>({...nativePoolOptions(),report:(message:string)=>output(message+'\n')});
