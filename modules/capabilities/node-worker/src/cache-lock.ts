import {createHash} from 'node:crypto';
import {mkdir,lstat,readFile,writeFile,rm} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {previousBoot} from './boot-evidence';
import type {BootEvidence} from './boot-evidence';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const reserve=async(path:string)=>{
    try{await mkdir(path);return true;}
    catch(e){if((e as NodeJS.ErrnoException)?.code==='EEXIST')return false;throw e;}
};
async function owner(lock:string):Promise<unknown>{
    try{
        const path=join(lock,'owner.json');
        if(!(await lstat(lock)).isDirectory()||!(await lstat(path)).isFile())return undefined;
        return JSON.parse(await readFile(path,'utf8'));
    }catch{return undefined;}
}
const inUse=(lock:string)=>Error('Worker cache is already in use: '+lock+
    ' (remove this lock only after confirming the worker and its child processes have stopped)');

async function recover(lock:string,boot:BootEvidence):Promise<void>{
    if(!previousBoot(await owner(lock),boot))throw inUse(lock);
    // Serialise recovery within this boot, even across competing processes.
    const gate=join(dirname(lock),'.recover-'+digest(basename(lock)+'\n'+JSON.stringify(boot)));
    if(!await reserve(gate))throw inUse(lock);
    try{
        if(!previousBoot(await owner(lock),boot))throw inUse(lock);
        await rm(lock,{recursive:true});
        if(!await reserve(lock))throw inUse(lock);
    }finally{await rm(gate,{recursive:true,force:true});}
}

export async function acquireCacheLock(root:string,name:string,boot:BootEvidence|undefined):Promise<()=>Promise<void>>{
    const lock=join(root,'.active-'+digest(name));
    if(!await reserve(lock)){
        if(!boot)throw inUse(lock);
        await recover(lock,boot);
    }
    let released:Promise<void>|undefined;
    const release=()=>released??=rm(lock,{recursive:true,force:true});
    try{
        if(boot)await writeFile(join(lock,'owner.json'),JSON.stringify(boot)+'\n',{flag:'wx'});
        return release;
    }catch(e){await release();throw e;}
}
