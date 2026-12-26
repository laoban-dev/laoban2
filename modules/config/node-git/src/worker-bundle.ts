import {randomUUID} from 'node:crypto';
import {gitAt as nativeGitAt} from './git-process';
// Bundle transfer is local-only, including repositories configured as partial clones.
const localGit=(directory:string)=>async(...args:string[])=>nativeGitAt(directory,{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'})(
    '-c','protocol.allow=never','-c','protocol.file.allow=always',...args);
const gitAt=(directory:string)=>async(...args:string[])=>(await localGit(directory)(...args)).trim();
const exactSha=(sha:string)=>/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha);
const requireSha=(sha:string)=>{if(!exactSha(sha))throw Error('Expected exact Git commit SHA');return sha;};
export async function workerGitHead(directory:string):Promise<string>{
    return requireSha(await gitAt(directory)('rev-parse','--verify','HEAD^{commit}'));
}
export async function workerGitProjectConfig(directory:string,sha:string):Promise<Uint8Array>{
    return new TextEncoder().encode(await localGit(directory)('show',requireSha(sha)+':./.laoban/laoban.yaml'));
}
async function commitExists(git:ReturnType<typeof gitAt>,sha:string):Promise<boolean>{
    try{return await git('cat-file','-t',requireSha(sha))==='commit';}
    catch(e){if((e as {code?:unknown}).code===128)return false;throw e;}
}
export type LocalBundlePlan=
    | {readonly mode:'none'}
    | {readonly mode:'full'|'incremental';readonly writeBundle:(destination:string)=>Promise<void>};

/** Pin the supplied commit, never a remote or a moving branch. The temporary
 * ref is needed because Git bundles advertise named refs, not raw object IDs. */
export async function planLocalWorkerBundle(source:string,sha:string,advertised?:string):Promise<LocalBundlePlan>{
    const git=gitAt(source);
    if(!await commitExists(git,sha))throw Error('Requested commit is not in the developer repository: '+sha);
    let base:string|undefined;
    if(advertised&&exactSha(advertised)&&await commitExists(git,advertised)){
        if(advertised===sha)return {mode:'none'};
        try{base=requireSha(await git('merge-base',sha,advertised));}
        catch(e){if((e as {code?:unknown}).code!==1)throw e;}
        // A worker at the advertised commit already has all its ancestors.
        if(base===sha)return {mode:'none'};
    }
    return {mode:base?'incremental':'full',async writeBundle(destination){
        const ref='refs/laoban/bundles/'+randomUUID();
        await git('update-ref',ref,sha);
        try{await git('bundle','create',destination,ref,...(base?['^'+base]:[]));}
        finally{await git('update-ref','-d',ref,sha);}
    }};
}

/** No remotes are configured. Initialise with the requested object format and
 * import only the advertised ref whose tip equals the exact requested commit. */
export async function initialiseWorkerRepository(directory:string,sha:string):Promise<void>{
    await gitAt(directory)('init','--object-format='+ (requireSha(sha).length===64?'sha256':'sha1'));
}
export async function checkoutWorkerRepository(directory:string,sha:string,bundle?:string):Promise<void>{
    const git=gitAt(directory);
    requireSha(sha);
    if(bundle){
        const heads=await git('bundle','list-heads',bundle);
        const match=/^([a-f0-9]{40}|[a-f0-9]{64}) (refs\/laoban\/bundles\/[a-f0-9-]+)$/.exec(heads);
        if(!match||match[1]!==sha||!match[2])throw Error('Git bundle does not identify the requested commit: '+sha);
        await git('bundle','verify',bundle);
        await git('fetch','--no-tags','--no-write-fetch-head','--no-recurse-submodules',bundle,match[2]);
    }
    if(!await commitExists(git,sha))throw Error('Worker repository is missing requested commit: '+sha);
    await git('checkout','--detach','--force',sha);
    if(await workerGitHead(directory)!==sha)throw Error('Worker checkout does not match requested commit: '+sha);
}
