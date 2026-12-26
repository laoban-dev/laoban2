import {createHash} from 'node:crypto';
import {mkdir,lstat,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {validSha} from '@laoban/worker';
import type {Jcl,JobResult} from '@laoban/worker';

export interface WorkerGit {
    readonly head:(directory:string)=>Promise<string>;
    readonly initialise:(directory:string,sha:string)=>Promise<void>;
    readonly checkout:(directory:string,sha:string,bundle?:string)=>Promise<void>;
}
const key=(name:string)=>createHash('sha256').update(name).digest('hex');
const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
const directoryExists=async(path:string)=>{
    try{return (await lstat(path)).isDirectory();}catch(e){if(missing(e))return false;throw e;}
};
export const defaultWorkerWorkspace=()=>join(homedir(),'.laoban','worker-workspaces');

/** A named worker owns its local cache exclusively. Registration cleanup
 * never touches these repositories. Names are hashed, not used as path names. */
export async function openWorkerRepositoryCache(root:string,name:string,git:WorkerGit){
    const cache=join(root,key(name)),lock=join(cache,'.active');
    await mkdir(cache,{recursive:true});
    try{await mkdir(lock);}catch(e){
        if((e as NodeJS.ErrnoException)?.code==='EEXIST')throw Error('Worker cache is already in use: '+cache+' (remove .active only after confirming the worker has stopped)');
        throw e;
    }
    const projects=new Map<string,string>();
    const release=()=>rm(lock,{recursive:true,force:true});
    const inventory=()=>Object.fromEntries(projects);
    const refresh=async(project:string)=>{
        const repository=join(cache,key(project),'repository');
        projects.delete(project);
        if(!await directoryExists(join(repository,'.git')))return;
        try{const sha=await git.head(repository);if(validSha(sha))projects.set(project,sha);}catch{/* An unavailable checkout is not advertised. */}
    };
    try{
        for(const entry of await readdir(cache,{withFileTypes:true})){
            if(!entry.isDirectory()||! /^[a-f0-9]{64}$/.test(entry.name))continue;
            try{
                const project=await readFile(join(cache,entry.name,'project.txt'),'utf8');
                if(project.trim()&&key(project)===entry.name)await refresh(project);
            }catch(e){if(!missing(e))throw e;}
        }
    }catch(e){await release();throw e;}
    async function synchronize(jcl:Jcl,evidenceDirectory:string):Promise<JobResult>{
        if(jcl.sync===undefined)throw Error('Production execution is not configured');
        const projectDirectory=join(cache,key(jcl.project)),repo=join(projectDirectory,'repository');
        try{
            await mkdir(repo,{recursive:true});
            if(!await directoryExists(join(repo,'.git')))await git.initialise(repo,jcl.sha);
            await writeFile(join(projectDirectory,'project.txt'),jcl.project);
            await git.checkout(repo,jcl.sha,jcl.sync==='none'?undefined:join(evidenceDirectory,'repository.bundle'));
            if(await git.head(repo)!==jcl.sha)throw Error('Worker checkout does not match requested commit: '+jcl.sha);
            return {status:'succeeded'};
        }finally{await refresh(jcl.project);}
    }
    return {inventory,synchronize,release};
}
