import {mkdir,readFile,writeFile,rm,lstat,readdir,link} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {dirname,join} from 'node:path';
import type {RenameFile} from '@laoban/filesystem';

export const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
export async function readJson<T>(path:string):Promise<T|undefined>{
    try{
        if(!(await lstat(path)).isFile())throw Error('Not an ordinary file: '+path);
        return JSON.parse(await readFile(path,'utf8')) as T;
    }catch(e){if(missing(e))return undefined;throw e;}
}
export async function writeJson(path:string,data:unknown,rename:RenameFile):Promise<void>{
    await mkdir(dirname(path),{recursive:true});
    const temp=path+'.'+randomUUID()+'.tmp';
    try{await writeFile(temp,JSON.stringify(data)+'\n',{flag:'wx'});await rename(temp,path);}
    finally{await rm(temp,{force:true});}
}
export async function dirs(path:string):Promise<string[]>{
    try{return (await readdir(path,{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>e.name).sort();}
    catch(e){if(missing(e))return [];throw e;}
}

/** Local NTFS/POSIX journal: publish a complete immutable file without replacing another writer. */
export async function writeLocalOnce(path:string,data:unknown):Promise<void>{
    const temp=path+'.'+randomUUID()+'.tmp';
    try{
        await writeFile(temp,JSON.stringify(data)+'\n',{flag:'wx'});
        try{await link(temp,path);}
        catch(e){
            if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
            if(JSON.stringify(await readJson(path))!==JSON.stringify(data))throw Error('Conflicting management result: '+path);
        }
    }finally{await rm(temp,{force:true});}
}
