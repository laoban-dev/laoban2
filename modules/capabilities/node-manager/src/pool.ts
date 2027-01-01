import {setupPoolRoles} from './pool-network';
import {requireElevation} from './elevation';
import {createPrivateKey,createPublicKey,randomBytes} from 'node:crypto';
import {copyFile,lstat,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {poolAccount,preparePoolNetwork,validName} from '@laoban/manager';
import {readJson,writeLocalOnce} from './files';
import {generateManagementKeys} from './signing';
import {exists,ordinaryDirectory,ensureDirectory,readPool,nativePoolRoot,setupPoolSmb,smbEnabled,inspectPoolSmb,removePoolSmb} from './pool-smb';
import type {Pool,PoolOptions} from './pool-smb';
export * from './pool-smb';
import {poolToolInstallerPath} from './worker-setup';

import {checkedPoolRelease,samePoolRelease} from './pool-release';
import type {PoolRelease} from './pool-release';
export * from './pool-release';
export interface EnrolOptions extends PoolRelease {readonly bootstrap:string}
interface Credential {readonly name:string;readonly password:string}
export interface Enrollment extends PoolRelease {
    readonly version:1;
    readonly name:string;
    readonly pool:string;
    readonly communication:string;
    readonly management:string;
    readonly workerCredential:Credential;
    readonly managerCredential:Credential;
}
export async function poolConfigured(pool:Pool):Promise<boolean>{
    return (await Promise.all(Object.values(pool.keys).map(exists))).every(Boolean);
}
async function poolActive(pool:Pool):Promise<boolean>{
    return await poolConfigured(pool)&&await smbEnabled(pool.root)&&!await exists(join(pool.root,'disabled.json'));
}
/** Execution discovery needs only the owned SMB shares, not manager signing keys. */
export async function defaultPool(root=nativePoolRoot()):Promise<Pool|undefined>{
    const pool=root?await readPool(root,'discovery'):undefined;
    return pool&&await smbEnabled(pool.root)&&await exists(pool.communication.directory)?pool:undefined;
}
async function ensureKeys(privatePath:string,publicPath:string):Promise<void>{
    if(!await exists(privatePath)){
        if(await exists(publicPath))throw Error('Pool private key is missing; refusing to replace identity');
        await generateManagementKeys(privatePath,publicPath);
    }
    const privateKey=createPrivateKey(await readFile(privatePath));
    if(privateKey.asymmetricKeyType!=='ed25519')throw Error('Invalid pool signing key');
    const expected=createPublicKey(privateKey).export({type:'spki',format:'pem'});
    if(!await exists(publicPath))await writeFile(publicPath,expected,{flag:'wx'});
    if(createPublicKey(await readFile(publicPath)).export({type:'spki',format:'pem'})!==expected)throw Error('Pool public key does not match private key');
}
export async function poolRelease(root:string):Promise<PoolRelease|undefined>{
    const r=await readJson<PoolRelease>(join(root,'release.json'));
    return r?checkedPoolRelease(r):undefined;
}
export async function initPool(options:PoolOptions,release?:PoolRelease):Promise<Pool>{
    const pinned=release?checkedPoolRelease(release):undefined;
    const previous=pinned?await poolRelease(options.root):undefined;
    if(previous&&pinned&&!samePoolRelease(previous,pinned))throw Error('Conflicting pool release settings');
    const pool=await setupPoolSmb(options),root=pool.root;
    if(pinned)await writeLocalOnce(join(root,'release.json'),pinned);
    await ensureDirectory(join(root,'enrol'));
    await ensureKeys(pool.keys.control,pool.keys.controlPublic);
    await ensureKeys(pool.keys.evidence,pool.keys.evidencePublic);
    await rm(join(root,'disabled.json'),{force:true});
    return pool;
}
const credential=(role:string):Credential=>({name:'lb'+role+randomBytes(7).toString('hex'),password:'Aa1!'+randomBytes(32).toString('base64url')});
function validCredential(c:Credential,role:string):boolean{
    return !!c&&new RegExp('^lb'+role+'[0-9a-f]{14}$').test(c.name)&&/^Aa1![A-Za-z0-9_-]{43}$/.test(c.password);
}
function validateEnrollment(pool:Pool,e:Enrollment,name:string):void{
    if(e.version!==1||e.name!==name||e.pool!==pool.owner||e.communication!==pool.communication.unc||e.management!==pool.management.unc||
        !validCredential(e.workerCredential,'w')||!validCredential(e.managerCredential,'m'))throw Error('Invalid stored enrolment: '+name);
    checkedPoolRelease(e);
}
const enrolFile=(pool:Pool,name:string)=>join(pool.root,'enrol',name,'enrolment.json');
async function enrollment(pool:Pool,name:string):Promise<Enrollment|undefined>{
    const existing=await readJson<Enrollment>(enrolFile(pool,name));
    if(existing)validateEnrollment(pool,existing,name);
    return existing;
}
async function copyOnce(source:string,destination:string):Promise<void>{
    if(!await exists(destination))await copyFile(source,destination,constants.COPYFILE_EXCL);
    if(!(await readFile(source)).equals(await readFile(destination)))throw Error('Enrolment file differs: '+destination);
}
export async function enrolPoolWorker(options:PoolOptions,name:string,setup:EnrolOptions):Promise<string>{
    if(!validName(name))throw Error('Enrolment requires a valid worker name');
    const release=checkedPoolRelease(setup);
    if(!(await lstat(setup.bootstrap)).isFile())throw Error('Expected an ordinary bootstrap script');
    await requireElevation(options);
    const pool=await readPool(options.root);
    if(!pool||!await poolActive(pool))throw Error('Initialize the worker pool first');
    const destination=join(pool.root,'enrol',name);
    await ensureDirectory(destination);
    let saved=await enrollment(pool,name);
    if(!saved){
        saved={version:1,name,pool:pool.owner,communication:pool.communication.unc,management:pool.management.unc,
            ...release,workerCredential:credential('w'),managerCredential:credential('m')};
        await writeLocalOnce(enrolFile(pool,name),saved);
    }
    if(!samePoolRelease(saved,release))
        throw Error('Enrolment already exists with different release settings; update the installed worker through its manager');
    // Confirm share ownership before adding either principal.
    await preparePoolNetwork(options.network,pool);
    await options.network.ensureAccount(poolAccount(pool,saved.workerCredential,false));
    await options.network.ensureAccount(poolAccount(pool,saved.managerCredential,true));
    await copyOnce(pool.keys.controlPublic,join(destination,'control-public.pem'));
    await copyOnce(pool.keys.evidence,join(destination,'evidence-private.pem'));
    await copyOnce(setup.bootstrap,join(destination,'install-laoban-worker.ps1'));
    await copyOnce(await poolToolInstallerPath(),join(destination,'install-laoban.ps1'));
    return destination;
}
async function enrolled(pool:Pool):Promise<Enrollment[]>{
    const folder=join(pool.root,'enrol');
    if(!await exists(folder))return [];
    await ordinaryDirectory(folder);
    const names=await readdir(folder,{withFileTypes:true});
    const results:Enrollment[]=[];
    for(const name of names){
        if(!name.isDirectory()||!validName(name.name))throw Error('Unknown enrolment record: '+name.name);
        const e=await enrollment(pool,name.name);
        if(e)results.push(e);
    }
    return results;
}
export async function poolStatus(options:PoolOptions){
    const pool=await readPool(options.root);
    if(!pool)return {initialized:false};
    const check=async(fn:()=>Promise<boolean>)=>{try{return await fn();}catch{return false;}};
    const network=await inspectPoolSmb(options,pool);
    const keys=await check(async()=>{
        for(const [privateKey,publicKey] of [[pool.keys.control,pool.keys.controlPublic],[pool.keys.evidence,pool.keys.evidencePublic]] as const){
            if(createPublicKey(createPrivateKey(await readFile(privateKey))).export({type:'spki',format:'pem'})!==createPublicKey(await readFile(publicKey)).export({type:'spki',format:'pem'}))return false;
        }
        return true;
    });
    const workers=await Promise.all((await enrolled(pool)).map(async e=>({name:e.name,
        executionAccess:await check(()=>options.network.inspectAccount(poolAccount(pool,e.workerCredential,false))),
        managementAccess:await check(()=>options.network.inspectAccount(poolAccount(pool,e.managerCredential,true)))})));
    const release=await poolRelease(pool.root);
    return {initialized:true,active:await poolActive(pool),host:pool.host,...network,keys,workers,...(release?{release}:{})};
}
export async function removePool(options:PoolOptions):Promise<void>{
    const pool=await removePoolSmb(options,p=>writeLocalOnce(join(p.root,'disabled.json'),{disabled:true}));
    if(!pool)return;
    for(const e of await enrolled(pool)){
        await options.network.disableAccount(poolAccount(pool,e.workerCredential,false));
        await options.network.disableAccount(poolAccount(pool,e.managerCredential,true));
    }
    // Preserve all local files, keys, enrollment records and job evidence.
}

/** One reusable, restricted SMB identity for a trusted workgroup fleet.
 * Credentials remain in the protected host root, outside both shares. */
export async function setupWorkerAccess(options:PoolOptions):Promise<{user:string;file:string}>{
    await requireElevation(options);
    const pool=await readPool(options.root);
    if(!pool||!await smbEnabled(pool.root)||pool.host.toLowerCase()!==options.host.toLowerCase())throw Error('Run laoban admin smb setup on the share host first');
    const file=join(pool.root,'worker-access.json');
    let saved=await readJson<Credential>(file);
    if(!saved){saved=credential('w');await writeLocalOnce(file,saved);}
    if(!validCredential(saved,'w'))throw Error('Invalid stored worker access credential');
    await preparePoolNetwork(options.network,pool);
    options.report?.('Create or verify restricted execution-share account '+saved.name);
    await options.network.ensureAccount(poolAccount(pool,saved,false));
    return {user:pool.host+'\\'+saved.name,file};
}

/** Managers are a trusted role in this pool; the shared evidence key never enters the execution share. */
export async function publishManagedPool(pool:Pool,roles=setupPoolRoles):Promise<void>{
    await roles(pool);
    const trust=join(pool.management.directory,'trust');
    await ensureDirectory(trust);
    await copyOnce(pool.keys.controlPublic,join(trust,'control-public.pem'));
    await copyOnce(pool.keys.evidence,join(trust,'evidence-private.pem'));
}
