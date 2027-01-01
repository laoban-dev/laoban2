import {createPrivateKey,createPublicKey} from 'node:crypto';
import {copyFile,lstat,readFile,rm,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {readJson,writeLocalOnce} from './files';
import {generateManagementKeys} from './signing';
import {exists,ensureDirectory,readPool,nativePoolRoot,setupPoolSmb,smbEnabled,inspectPoolSmb,removePoolSmb} from './pool-smb';
import type {Pool,PoolOptions} from './pool-smb';
export * from './pool-smb';

import {checkedPoolRelease,samePoolRelease} from './pool-release';
import type {PoolRelease} from './pool-release';
export * from './pool-release';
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
    await ensureKeys(pool.keys.control,pool.keys.controlPublic);
    await ensureKeys(pool.keys.evidence,pool.keys.evidencePublic);
    await rm(join(root,'disabled.json'),{force:true});
    return pool;
}
async function copyOnce(source:string,destination:string):Promise<void>{
    if(!await exists(destination))await copyFile(source,destination,constants.COPYFILE_EXCL);
    if(!(await lstat(destination)).isFile()||!(await readFile(source)).equals(await readFile(destination)))throw Error('Pool trust file differs: '+destination);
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
    const release=await poolRelease(pool.root);
    return {initialized:true,active:await poolActive(pool),host:pool.host,...network,keys,...(release?{release}:{})};
}
export async function removePool(options:PoolOptions):Promise<void>{
    await removePoolSmb(options,p=>writeLocalOnce(join(p.root,'disabled.json'),{disabled:true}));
}

/** Managers are a trusted role in this pool; the shared evidence key never enters the execution share. */
export async function publishManagedPool(pool:Pool):Promise<void>{
    await ensureDirectory(join(pool.management.directory,'managers'));
    const trust=join(pool.management.directory,'trust');
    await ensureDirectory(trust);
    await copyOnce(pool.keys.controlPublic,join(trust,'control-public.pem'));
    await copyOnce(pool.keys.evidence,join(trust,'evidence-private.pem'));
}
