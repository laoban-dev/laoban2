import type {CliTypeclass,CliArgumentValue,CommandDefinition} from '@laoban/cli-transport';
import {registerCommand} from '@laoban/cli-transport';
import {poolConfigured,poolRelease,resolvePoolRelease,initPool,publishManagedPool,nativePoolOptions,poolStatus,removePool} from '@laoban/node-manager';
import type {Pool} from '@laoban/node-manager';
export type DiscoverPool=()=>Promise<Pool|undefined>;
type ReleaseOptions={laobanVersion?:string;managerVersion?:string;winswSha256?:string};
const releaseOptions=[
    {flags:'--laoban-version <version>',description:'Exact published Laoban version'},
    {flags:'--manager-version <version>',description:'Exact published manager version'},
    {flags:'--winsw-sha256 <digest>',description:'Override with independently verified legacy WinSW 2.12 SHA256'}];
export function registerWorkerPool<C>(cli:CliTypeclass<C>,worker:C,output:(s:string)=>void):void{
    const nativePoolOptions=()=>reportedPoolOptions(output);
    const pool=cli.command(worker,'pool');cli.description(pool,'Provision and inspect the local Windows worker pool');
    registerCommand(cli,pool,{name:'init',description:'Initialize signed remote management and SMB shares (Windows access managed separately)',
        options:releaseOptions,action:async(_args:[],o:ReleaseOptions)=>{const options={...nativePoolOptions(),report:(message:string)=>output(message+'\n')};
            const release=Object.values(o).some(Boolean)?await resolvePoolRelease(o,await poolRelease(options.root)):undefined;
            const p=await initPool(options,release);
            await publishManagedPool(p);
            output('Worker pool ready: '+p.communication.unc+' and '+p.management.unc+'\n');
            output('Windows share access is administered separately. Worker services need communication read/write; managers also need management/managers read/write and management/trust read-only. Keep management inaccessible to workers.\n');}});
    registerCommand(cli,pool,{name:'status',description:'Inspect signed management pool and SMB shares',
        action:async()=>{output(JSON.stringify(await poolStatus(nativePoolOptions()),null,2)+'\n');}});
    registerCommand(cli,pool,{name:'remove',description:'Remove owned shares and firewall rule; retain evidence and keys',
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
    if(ownPool&&!o.evidenceKey&&!await poolConfigured(p))throw Error('No signed remote manager pool configured. Use admin worker list for ordinary workers.');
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
