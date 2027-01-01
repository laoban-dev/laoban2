import type {RenameFile} from '@laoban/filesystem';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {validName,validVersion} from '@laoban/manager';
import type {ManagerState} from '@laoban/manager';
import {readJson,writeJson} from './files';

export interface MachineConfig {
    readonly name:string;
    readonly communication:string;
    readonly management:string;
    readonly node:string;
    readonly npmCli:string;
    readonly git:string;
    readonly winsw:string;
    readonly managerEntry:string;
    readonly managerVersion:string;
    readonly managementPublicKey:string;
    readonly evidencePrivateKey:string;
    readonly workerConfig:string;
    readonly poolAccess?:'windows';
    readonly accessMode?:'filesystem';
    readonly workerAccount:'LocalService'|'NetworkService';
}
export interface Machine extends MachineConfig {readonly root:string;readonly config:string}
const inside=(a:string,b:string)=>{const r=relative(a,b);return !r||(r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r));};
function validateMachinePaths(raw:MachineConfig,root:string):void{
    for(const path of [raw.communication,raw.management,raw.node,raw.npmCli,raw.git,raw.winsw,raw.managerEntry,raw.managementPublicKey,raw.evidencePrivateKey,raw.workerConfig])
        if(typeof path!=='string'||!isAbsolute(path))throw Error('Machine configuration requires absolute paths');
    if(inside(raw.communication,raw.management)||inside(raw.management,raw.communication))
        throw Error('Management and worker communication need separate non-nested directories with independent permissions');
    if(process.platform==='win32'&&!/^[A-Za-z]:[\\/]/.test(root))throw Error('Machine installation must be on a local drive');
    if(inside(raw.management,root)||inside(raw.communication,root))throw Error('Machine installation must be local and separate from shared directories');
}
export async function loadMachine(file:string):Promise<Machine>{
    const config=resolve(file),raw=await readJson<MachineConfig>(config);
    if(!raw||!validName(raw.name)||!validVersion(raw.managerVersion)||!['LocalService','NetworkService'].includes(raw.workerAccount)||(raw.poolAccess!==undefined&&raw.poolAccess!=='windows'))
        throw Error('Invalid machine configuration: '+config);
    const root=dirname(config);
    validateMachinePaths(raw,root);
    return {...raw,config,root};
}
export const statePath=(m:Machine)=>join(m.root,'state.json');
export async function readState(m:Machine):Promise<ManagerState>{
    const s=await readJson<ManagerState>(statePath(m));
    if(!s||!validVersion(s.version)||typeof s.desiredRunning!=='boolean'||
        (s.pending&&(!validVersion(s.pending.previous)||!validVersion(s.pending.target)||typeof s.pending.wasRunning!=='boolean'||
            ![s.pending.previous,s.pending.target].includes(s.version)||
            (s.pending.phase!==undefined&&(s.pending.phase!=='rollback-restored'||s.version!==s.pending.previous)))))throw Error('Invalid or missing manager state');
    return s;
}
export const saveState=(m:Machine,s:ManagerState,rename:RenameFile)=>writeJson(statePath(m),s,rename);
export const workerId=(m:Machine)=>'laoban-worker-'+m.name;
export const managerId=(m:Machine)=>'laoban-manager-'+m.name;
export const runDirectory=(m:Machine)=>join(m.root,'worker-run');

/** Defaults are machine-local, never relative to the current project. */
export function machineConfigPath(config?:string):string{
    if(config)return config;
    if(process.platform!=='win32'||!process.env.ProgramData)throw Error('Specify --config <path> for a non-default machine installation');
    return join(process.env.ProgramData,'LaobanWorker','manager.json');
}
export const localManagementDirectory=(m:Machine)=>join(m.root,'manager-private','management');
export function localManagerKeys(m:Machine,key?:string,evidenceKey?:string):{key:string;evidenceKey:string}{
    const local=join(m.root,'manager-private');
    if(m.poolAccess==='windows')return {key:key??join(local,'local-control-private.pem'),evidenceKey:evidenceKey??join(local,'local-evidence-public.pem')};
    if(m.management===join(local,'management'))return {key:key??join(local,'control-private.pem'),evidenceKey:evidenceKey??join(local,'evidence-public.pem')};
    if(!key||!evidenceKey)throw Error('Legacy remote manager requires --key and --evidence-key');
    return {key,evidenceKey};
}
