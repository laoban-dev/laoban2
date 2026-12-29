import {createPrivateKey,createPublicKey,randomBytes,randomUUID} from 'node:crypto';
import {copyFile,lstat,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {hostname} from 'node:os';
import {join,resolve} from 'node:path';
import {poolAccount,preparePoolNetwork,removePoolNetwork,validName,validVersion} from '@laoban/manager';
import type {PoolDefinition,PoolNetwork} from '@laoban/manager';
import {missing,readJson,writeLocalOnce} from './files';
import {generateManagementKeys} from './signing';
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
export interface PoolRelease {
    readonly laobanVersion:string;
    readonly managerVersion:string;
    readonly winSwSha256:string;
}
export interface EnrolOptions extends PoolRelease {readonly bootstrap:string}
interface Credential {readonly name:string;readonly password:string}
export interface Enrollment {
    readonly version:1;
    readonly name:string;
    readonly pool:string;
    readonly communication:string;
    readonly management:string;
    readonly laobanVersion:string;
    readonly managerVersion:string;
    readonly winSwSha256:string;
    readonly workerCredential:Credential;
    readonly managerCredential:Credential;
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
async function exists(path:string):Promise<boolean>{
    try{await lstat(path);return true;}catch(e){if(missing(e))return false;throw e;}
}
async function ordinaryDirectory(path:string):Promise<void>{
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
export async function defaultPool():Promise<Pool|undefined>{
    const root=nativePoolRoot();
    return root&&!await exists(join(root,'disabled.json'))?readPool(root):undefined;
}
async function ensureDirectory(path:string):Promise<void>{
    await mkdir(path,{recursive:true});await ordinaryDirectory(path);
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
const releaseValid=(r:PoolRelease)=>validVersion(r.laobanVersion)&&validVersion(r.managerVersion)&&/^[a-fA-F0-9]{64}$/.test(r.winSwSha256);
export function checkedPoolRelease(r:PoolRelease):PoolRelease{
    if(!releaseValid(r))throw Error('Set exact Laoban and manager versions and verified WinSW SHA256 together');
    return {laobanVersion:r.laobanVersion,managerVersion:r.managerVersion,winSwSha256:r.winSwSha256.toLowerCase()};
}
export async function poolRelease(root:string):Promise<PoolRelease|undefined>{
    const r=await readJson<PoolRelease>(join(root,'release.json'));
    return r?checkedPoolRelease(r):undefined;
}
export async function initPool(options:PoolOptions,release?:PoolRelease):Promise<Pool>{
    const pinned=release?checkedPoolRelease(release):undefined;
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
    if(pinned)await writeLocalOnce(join(root,'release.json'),pinned);
    await ensureKeys(pool.keys.control,pool.keys.controlPublic);
    await ensureKeys(pool.keys.evidence,pool.keys.evidencePublic);
    for(const share of [pool.communication,pool.management])await ensureDirectory(share.directory);
    await ensureDirectory(join(root,'enrol'));
    await preparePoolNetwork(options.network,pool);
    await rm(join(root,'disabled.json'),{force:true});
    return pool;
}
const credential=(role:string):Credential=>({name:'lb'+role+randomBytes(7).toString('hex'),password:'Aa1!'+randomBytes(32).toString('base64url')});
function validCredential(c:Credential,role:string):boolean{
    return !!c&&new RegExp('^lb'+role+'[0-9a-f]{14}$').test(c.name)&&/^Aa1![A-Za-z0-9_-]{43}$/.test(c.password);
}
function validateEnrollment(pool:Pool,e:Enrollment,name:string):void{
    if(e.version!==1||e.name!==name||e.pool!==pool.owner||e.communication!==pool.communication.unc||e.management!==pool.management.unc||
        !validVersion(e.laobanVersion)||!validVersion(e.managerVersion)||!/^([a-f0-9]{64})$/.test(e.winSwSha256)||
        !validCredential(e.workerCredential,'w')||!validCredential(e.managerCredential,'m'))throw Error('Invalid stored enrolment: '+name);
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
    if(!validName(name)||!releaseValid(setup))
        throw Error('Enrolment requires a valid worker name, exact versions and verified WinSW SHA256');
    if(!(await lstat(setup.bootstrap)).isFile())throw Error('Expected an ordinary bootstrap script');
    const pool=await readPool(options.root);
    if(!pool||await exists(join(pool.root,'disabled.json')))throw Error('Initialize the worker pool first');
    const destination=join(pool.root,'enrol',name);
    await ensureDirectory(destination);
    let saved=await enrollment(pool,name);
    const release=checkedPoolRelease(setup);
    if(!saved){
        saved={version:1,name,pool:pool.owner,communication:pool.communication.unc,management:pool.management.unc,
            ...release,workerCredential:credential('w'),managerCredential:credential('m')};
        await writeLocalOnce(enrolFile(pool,name),saved);
    }
    if(saved.laobanVersion!==release.laobanVersion||saved.managerVersion!==release.managerVersion||saved.winSwSha256!==release.winSwSha256)
        throw Error('Enrolment already exists with different release settings; update the installed worker through its manager');
    // Confirm share ownership before adding either principal.
    await preparePoolNetwork(options.network,pool);
    await options.network.ensureAccount(poolAccount(pool,saved.workerCredential,false));
    await options.network.ensureAccount(poolAccount(pool,saved.managerCredential,true));
    await copyOnce(pool.keys.controlPublic,join(destination,'control-public.pem'));
    await copyOnce(pool.keys.evidence,join(destination,'evidence-private.pem'));
    await copyOnce(setup.bootstrap,join(destination,'install-laoban-worker.ps1'));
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
    const communication=await check(()=>options.network.inspectShare(pool.communication,pool.owner));
    const management=await check(()=>options.network.inspectShare(pool.management,pool.owner));
    const firewall=await check(()=>options.network.inspectFirewall(pool.owner));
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
    return {initialized:true,active:!await exists(join(pool.root,'disabled.json')),host:pool.host,communication,management,firewall,keys,workers,...(release?{release}:{})};
}
export async function removePool(options:PoolOptions):Promise<void>{
    const pool=await readPool(options.root);
    if(!pool)return;
    await writeLocalOnce(join(pool.root,'disabled.json'),{disabled:true});
    await removePoolNetwork(options.network,pool);
    for(const e of await enrolled(pool)){
        await options.network.disableAccount(poolAccount(pool,e.workerCredential,false));
        await options.network.disableAccount(poolAccount(pool,e.managerCredential,true));
    }
    // Preserve all local files, keys, enrollment records and job evidence.
}

export async function poolBootstrapPath():Promise<string>{
    for(const file of [join(__dirname,'install-laoban-worker.ps1'),join(__dirname,'../../../../docs/worker/install-laoban-worker.ps1')]){
        if(await exists(file))return file;
    }
    throw Error('Bootstrap script missing; supply --bootstrap with the trusted installation script');
}
