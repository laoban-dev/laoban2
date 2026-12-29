import {acquireCacheLock} from './cache-lock';
import {nativeBootEvidence} from './boot-evidence';
import type {BootEvidence} from './boot-evidence';
import {mkdir,mkdtemp,lstat,readFile,writeFile,readdir,rm,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {nextSequenceNumber} from '@laoban/filesystem';
import {validSha} from '@laoban/worker';
import type {Jcl,JobResult} from '@laoban/worker';

export interface WorkerGit {
    readonly head:(directory:string)=>Promise<string>;
    readonly initialise:(directory:string,sha:string)=>Promise<void>;
    readonly checkout:(directory:string,sha:string,bundle?:string)=>Promise<void>;
}
const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
const directoryExists=async(path:string)=>{
    try{return (await lstat(path)).isDirectory();}catch(e){if(missing(e))return false;throw e;}
};
const readName=async(path:string):Promise<string|undefined>=>{
    try{
        const raw:unknown=JSON.parse(await readFile(path,'utf8'));
        if(typeof raw!=='string'||!raw.trim())throw Error('Invalid cache identity: '+path);
        return raw;
    }catch(e){if(missing(e))return undefined;throw e;}
};
async function writeName(path:string,name:string){
    const temp=path+'.tmp';
    try{
        await writeFile(temp,JSON.stringify(name)+'\n',{flag:'wx'});
        await rename(temp,path);
    }finally{await rm(temp,{force:true});}
}
async function numberedDirectories(root:string,prefix:string):Promise<string[]>{
    return (await readdir(root,{withFileTypes:true})).filter(e=>e.isDirectory()&&
        e.name.startsWith(prefix)&&/^[0-9]{3,}$/.test(e.name.slice(prefix.length))).map(e=>e.name);
}
async function reserveDirectory(root:string,prefix:string):Promise<string>{
    for(;;){
        const id=prefix+nextSequenceNumber(prefix,await readdir(root),/^(?:\.json)?$/);
        try{await mkdir(join(root,id));return id;}
        catch(e){if((e as NodeJS.ErrnoException)?.code!=='EEXIST')throw e;}
    }
}
export const defaultWorkerWorkspace=()=>join(homedir(),'.laoban','worker-workspaces');

async function namedCacheDirectory(root:string,name:string):Promise<string>{
    const matches:string[]=[];
    for(const id of await numberedDirectories(root,'w'))
        if(await readName(join(root,id,'worker.json'))===name)matches.push(id);
    if(matches.length>1)throw Error('Duplicate worker cache identity: '+name);
    const workerId=matches[0]??await reserveDirectory(root,'w');
    const cache=join(root,workerId);
    if(!matches.length)await writeName(join(cache,'worker.json'),name);
    return cache;
}

/** A named worker owns its cache exclusively. Only the lock uses a digest:
 * Git paths have short numeric components and identity metadata outside Git. */
async function openNamedWorkerRepositoryCache(root:string,name:string,git:WorkerGit,boot?:BootEvidence){
    if(!name.trim())throw Error('Worker cache name must not be empty');
    await mkdir(root,{recursive:true});
    const release=await acquireCacheLock(root,name,boot);
    try{
        const cache=await namedCacheDirectory(root,name);
        const projects=new Map<string,string>(),locations=new Map<string,string>();
        const inventory=()=>Object.fromEntries(projects);
        const refresh=async(project:string,repository:string)=>{
            projects.delete(project);
            if(!await directoryExists(join(repository,'.git')))return;
            try{const sha=await git.head(repository);if(validSha(sha))projects.set(project,sha);}catch{/* An unavailable checkout is not advertised. */}
        };
        // The metadata is authoritative even if a checkout was removed.
        for(const entry of await readdir(cache,{withFileTypes:true})){
            if(!entry.isFile()||!/^p[0-9]{3,}\.json$/.test(entry.name))continue;
            const id=entry.name.slice(0,-5);
            const project=await readName(join(cache,entry.name));
            if(project===undefined)continue;
            if(locations.has(project))throw Error('Duplicate project cache identity: '+project);
            const repo=join(cache,id);
            locations.set(project,repo);
            await refresh(project,repo);
        }
        async function prepare(jcl:Jcl,evidenceDirectory:string):Promise<string>{
            if(jcl.sync===undefined)throw Error('Production execution is not configured');
            let repo=locations.get(jcl.project);
            if(!repo){
                const id=await reserveDirectory(cache,'p');
                repo=join(cache,id);
                await writeName(join(cache,id+'.json'),jcl.project);
                locations.set(jcl.project,repo);
            }
            try{
                await mkdir(repo,{recursive:true});
                if(!await directoryExists(join(repo,'.git')))await git.initialise(repo,jcl.sha);
                await git.checkout(repo,jcl.sha,jcl.sync==='none'?undefined:join(evidenceDirectory,'repository.bundle'));
                if(await git.head(repo)!==jcl.sha)throw Error('Worker checkout does not match requested commit: '+jcl.sha);
                return repo;
            }finally{await refresh(jcl.project,repo);}
        }
        return {inventory,prepare,refresh,synchronize:async(jcl:Jcl,evidenceDirectory:string):Promise<JobResult>=>{await prepare(jcl,evidenceDirectory);return {status:'succeeded'};},release};
    }catch(e){await release();throw e;}
}

/** Omitting the cache root gives an unnamed worker an isolated OS temporary
 * directory. Only that newly allocated directory is removed on release;
 * the shared communication root and named caches are never touched. */
export async function openWorkerRepositoryCache(root:string|undefined,name:string,git:WorkerGit,readBoot:()=>Promise<BootEvidence|undefined>=nativeBootEvidence){
    if(root!==undefined)return openNamedWorkerRepositoryCache(root,name,git,await readBoot());
    const temporary=await mkdtemp(join(tmpdir(),'lw-'));
    const release=()=>rm(temporary,{recursive:true,force:true,maxRetries:3,retryDelay:100});
    try{
        const cache=await openNamedWorkerRepositoryCache(temporary,name,git);
        return {...cache,release};
    }catch(e){await release();throw e;}
}
