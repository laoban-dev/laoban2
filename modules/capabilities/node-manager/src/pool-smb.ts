import {randomUUID} from 'node:crypto';
import {lstat,mkdir,readdir,rm} from 'node:fs/promises';
import {hostname} from 'node:os';
import {join,resolve} from 'node:path';
import {preparePoolNetwork,removePoolNetwork,shareSetupDescription,firewallSetupDescription} from '@laoban/manager';
import type {PoolDefinition,PoolNetwork} from '@laoban/manager';
import {missing,readJson,writeLocalOnce} from './files';
import {protectPoolDirectory,windowsPoolNetwork,windowsAdministrator} from './pool-network';

interface PoolIdentity {readonly version:1;readonly id:string;readonly host:string}
export interface Pool extends PoolDefinition {
    readonly root:string;
    readonly host:string;
    readonly keys:{readonly control:string;readonly controlPublic:string;readonly evidence:string;readonly evidencePublic:string};
}
export interface PoolOptions {
    readonly root:string;
    readonly host:string;
    readonly network:PoolNetwork;
    readonly protect:(directory:string)=>Promise<void>;
    readonly administrator?:()=>Promise<boolean>;
    readonly report?:(message:string)=>void;
}
const marker=(root:string)=>join(root,'pool.json');
export const nativePoolRoot=()=>process.platform==='win32'&&process.env.ProgramData?join(process.env.ProgramData,'LaobanPool'):undefined;
export function nativePoolOptions():PoolOptions{
    const root=nativePoolRoot();
    if(!root)throw Error('Pool administration requires Windows with ProgramData');
    return {root,host:hostname(),network:windowsPoolNetwork(),protect:protectPoolDirectory,administrator:windowsAdministrator};
}
const hostName=(s:string)=>/^[a-z0-9][a-z0-9-]{0,62}$/i.test(s);
const shares=(root:string,host:string)=>{
    const share=(name:string)=>({name:'worker-'+name,directory:join(root,name),unc:'\\\\'+host+'\\worker-'+name});
    return {communication:share('communication'),management:share('management')};
};
function describe(root:string,identity:PoolIdentity):Pool{
    if(identity.version!==1||!/^([a-f0-9-]{36})$/.test(identity.id)||!hostName(identity.host))throw Error('Invalid pool identity');
    return {root,host:identity.host,owner:'LaobanPool-'+identity.id,
        ...shares(root,identity.host),
        keys:{control:join(root,'control-private.pem'),controlPublic:join(root,'control-public.pem'),
            evidence:join(root,'evidence-private.pem'),evidencePublic:join(root,'evidence-public.pem')}};
}
export async function exists(path:string):Promise<boolean>{
    try{await lstat(path);return true;}catch(e){if(missing(e))return false;throw e;}
}
export async function ordinaryDirectory(path:string):Promise<void>{
    const stat=await lstat(path);
    if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Expected ordinary pool directory: '+path);
}
export async function readPool(root:string,mode:'administration'|'discovery'='administration'):Promise<Pool|undefined>{
    if(!await exists(root))return undefined;
    await ordinaryDirectory(root);
    const identity=await readJson<PoolIdentity>(marker(root));
    if(!identity){
        if(mode==='discovery'||!(await readdir(root)).length)return undefined;
        throw Error('Refusing to adopt an existing nonempty directory without a pool identity: '+root);
    }
    return describe(root,identity);
}
export async function ensureDirectory(path:string):Promise<void>{
    await mkdir(path,{recursive:true});await ordinaryDirectory(path);
}

const administratorRequired='Run PowerShell as Administrator, then retry.';
async function reportElevation(options:PoolOptions):Promise<boolean>{
    if(!options.administrator)return true;
    options.report?.('Checking Windows administrator privileges');
    const elevated=await options.administrator();
    options.report?.('Windows administrator privileges: '+(elevated?'yes':'no'));
    return elevated;
}
async function requireElevation(options:PoolOptions):Promise<void>{
    if(!await reportElevation(options))throw Error(administratorRequired+' No changes were made.');
}
async function setupRoot(options:PoolOptions){
    const root=resolve(options.root);
    if(!hostName(options.host))throw Error('Use a valid Windows computer name');
    const existing=await readPool(root);
    if(existing&&existing.host.toLowerCase()!==options.host.toLowerCase())throw Error('Pool belongs to a different host');
    return {root,existing};
}
const protectDescription=(root:string)=>'Protect pool directory '+root+' (SYSTEM, Administrators and current user; remove inherited access)';
const directoryDescription=(directory:string)=>'Ensure directory '+directory;

export async function previewPoolSmb(options:PoolOptions):Promise<void>{
    const report=options.report??(()=>{});
    report('SMB setup preview (no changes will be made)');
    if(!await reportElevation(options))report('Setup requires elevation. '+administratorRequired);
    const {root,existing}=await setupRoot(options);
    report(directoryDescription(root));
    report(existing?'Reuse existing pool identity and directory permissions':protectDescription(root));
    if(!existing)report('Create pool identity in '+marker(root));
    report('Mark SMB setup incomplete until all shares and firewall are ready');
    const definitions=shares(root,options.host);
    for(const share of Object.values(definitions))report(directoryDescription(share.directory));
    for(const share of Object.values(definitions))report(shareSetupDescription(share));
    report(firewallSetupDescription);
    report('Mark SMB setup complete; no accounts, signing keys or services will be created');
}

/** Own only the local directories, SMB shares and narrowly scoped firewall.
 * The pool's trust, enrolments and release settings are separate. */
export async function setupPoolSmb(options:PoolOptions):Promise<Pool>{
    const report=options.report??(()=>{});
    await requireElevation(options);
    const {root,existing}=await setupRoot(options);
    report(directoryDescription(root));
    if(!await exists(root))await mkdir(root);
    await ordinaryDirectory(root);
    if(!existing){
        if((await readdir(root)).length)throw Error('Refusing to adopt an existing nonempty directory');
        report(protectDescription(root));
        await options.protect(root);
        if((await readdir(root)).length)throw Error('Unexpected content appeared during pool initialization');
        report('Create pool identity in '+marker(root));
        await writeLocalOnce(marker(root),{version:1,id:randomUUID(),host:options.host});
    }else report('Reuse existing pool identity and directory permissions');
    const pool=await readPool(root);
    if(!pool||pool.host.toLowerCase()!==options.host.toLowerCase())throw Error('Pool belongs to a different host');
    await writeLocalOnce(join(root,'smb-disabled.json'),{disabled:true});
    for(const share of [pool.communication,pool.management]){
        report(directoryDescription(share.directory));
        await ensureDirectory(share.directory);
    }
    await preparePoolNetwork(options.network,pool,report);
    await rm(join(root,'smb-disabled.json'),{force:true});
    return pool;
}
export async function smbEnabled(root:string):Promise<boolean>{
    return !await exists(join(root,'smb-disabled.json'));
}
export async function inspectPoolSmb(options:PoolOptions,pool:Pool){
    const check=async(fn:()=>Promise<boolean>)=>{try{return await fn();}catch{return false;}};
    const communication=await check(()=>options.network.inspectShare(pool.communication,pool.owner));
    const management=await check(()=>options.network.inspectShare(pool.management,pool.owner));
    const firewall=await check(()=>options.network.inspectFirewall(pool.owner));
    return {communication,management,firewall};
}
export async function poolSmbStatus(options:PoolOptions){
    const pool=await readPool(options.root);
    if(!pool)return {initialized:false};
    return {initialized:true,host:pool.host,active:await smbEnabled(pool.root),...await inspectPoolSmb(options,pool)};
}
export async function removePoolSmb(options:PoolOptions):Promise<void>{
    const pool=await readPool(options.root);
    if(!pool)return;
    if(pool.host.toLowerCase()!==options.host.toLowerCase())throw Error('Pool belongs to a different host');
    await writeLocalOnce(join(pool.root,'smb-disabled.json'),{disabled:true});
    await removePoolNetwork(options.network,pool);
}
