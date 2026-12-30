import {randomUUID} from 'node:crypto';
import {lstat,mkdir,readdir,rm} from 'node:fs/promises';
import {hostname} from 'node:os';
import {join,resolve} from 'node:path';
import {preparePoolNetwork,removePoolNetwork} from '@laoban/manager';
import type {PoolDefinition,PoolNetwork} from '@laoban/manager';
import {missing,readJson,writeLocalOnce} from './files';
import {protectPoolDirectory,windowsPoolNetwork} from './pool-network';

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
}
const marker=(root:string)=>join(root,'pool.json');
export const nativePoolRoot=()=>process.platform==='win32'&&process.env.ProgramData?join(process.env.ProgramData,'LaobanPool'):undefined;
export function nativePoolOptions():PoolOptions{
    const root=nativePoolRoot();
    if(!root)throw Error('Pool administration requires Windows with ProgramData');
    return {root,host:hostname(),network:windowsPoolNetwork(),protect:protectPoolDirectory};
}
const hostName=(s:string)=>/^[a-z0-9][a-z0-9-]{0,62}$/i.test(s);
function describe(root:string,identity:PoolIdentity):Pool{
    if(identity.version!==1||!/^([a-f0-9-]{36})$/.test(identity.id)||!hostName(identity.host))throw Error('Invalid pool identity');
    const share=(name:string)=>({name:'worker-'+name,directory:join(root,name),unc:'\\\\'+identity.host+'\\worker-'+name});
    return {root,host:identity.host,owner:'LaobanPool-'+identity.id,
        communication:share('communication'),management:share('management'),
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
export async function readPool(root:string):Promise<Pool|undefined>{
    if(!await exists(root))return undefined;
    await ordinaryDirectory(root);
    const identity=await readJson<PoolIdentity>(marker(root));
    if(!identity)throw Error('Missing pool identity: '+root);
    return describe(root,identity);
}
export async function ensureDirectory(path:string):Promise<void>{
    await mkdir(path,{recursive:true});await ordinaryDirectory(path);
}

/** Own only the local directories, SMB shares and narrowly scoped firewall.
 * The pool's trust, enrolments and release settings are separate. */
export async function setupPoolSmb(options:PoolOptions):Promise<Pool>{
    const root=resolve(options.root);
    if(!hostName(options.host))throw Error('Use a valid Windows computer name');
    if(!await exists(root))await mkdir(root);
    await ordinaryDirectory(root);
    if(!await exists(marker(root))){
        if((await readdir(root)).length)throw Error('Refusing to adopt an existing nonempty directory');
        await options.protect(root);
        if((await readdir(root)).length)throw Error('Unexpected content appeared during pool initialization');
        await writeLocalOnce(marker(root),{version:1,id:randomUUID(),host:options.host});
    }
    const pool=await readPool(root);
    if(!pool||pool.host.toLowerCase()!==options.host.toLowerCase())throw Error('Pool belongs to a different host');
    await writeLocalOnce(join(root,'smb-disabled.json'),{disabled:true});
    for(const share of [pool.communication,pool.management])await ensureDirectory(share.directory);
    await preparePoolNetwork(options.network,pool);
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
