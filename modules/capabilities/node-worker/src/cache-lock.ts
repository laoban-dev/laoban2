import {createHash} from 'node:crypto';
import {mkdir,lstat,readFile,writeFile,rm} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {previousBoot,nativeBootEvidence,validBootEvidence} from './boot-evidence';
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

type Recoverable=(owner:unknown)=>boolean;
async function recover(lock:string,boot:BootEvidence,canRecover:Recoverable):Promise<void>{
    if(!canRecover(await owner(lock)))throw inUse(lock);
    // Serialise recovery within this boot, even across competing processes.
    const gate=join(dirname(lock),'.recover-'+digest(basename(lock)+'\n'+JSON.stringify(boot)));
    if(!await reserve(gate))throw inUse(lock);
    try{
        if(!canRecover(await owner(lock)))throw inUse(lock);
        await rm(lock,{recursive:true});
        if(!await reserve(lock))throw inUse(lock);
    }finally{await rm(gate,{recursive:true,force:true});}
}

export async function acquireCacheLock(root:string,name:string,boot:BootEvidence|undefined,options?:{evidence:unknown;recover:Recoverable}):Promise<()=>Promise<void>>{
    const lock=join(root,'.active-'+digest(name));
    if(!await reserve(lock)){
        if(!boot)throw inUse(lock);
        await recover(lock,boot,options?.recover??(old=>previousBoot(old,boot)));
    }
    let released:Promise<void>|undefined;
    const release=()=>released??=rm(lock,{recursive:true,force:true});
    try{
        if(boot)await writeFile(join(lock,'owner.json'),JSON.stringify(options?.evidence??boot)+'\n',{flag:'wx'});
        return release;
    }catch(e){await release();throw e;}
}

/** The manager owns control/journal state, not worker checkouts. A conclusively
 * absent manager process can be replaced on the same boot; worker cache locks
 * still require a previous boot because descendants can outlive the worker. */
export async function acquireManagerOwnership(root:string,name:string,readBoot=nativeBootEvidence,
    pid=process.pid,absent=(previous:number)=>{
        try{process.kill(previous,0);return false;}
        catch(e){return (e as NodeJS.ErrnoException).code==='ESRCH';}
    }):Promise<()=>Promise<void>>{
    await mkdir(root,{recursive:true});
    const boot=await readBoot();
    return acquireCacheLock(root,'manager:'+name,boot,{evidence:{boot,pid},recover:old=>{
        const record=old as {boot?:unknown;pid?:number}|null;
        if(!boot||!record||!validBootEvidence(record.boot))return false;
        if(previousBoot(record.boot,boot))return true;
        if(record.boot.kind!==boot.kind||record.boot.host!==boot.host)return false;
        // Refuse ambiguous boot evidence or PID reuse; disappearance is positive proof.
        const same=record.boot.kind==='linux'&&boot.kind==='linux'?record.boot.id===boot.id:
            record.boot.kind==='windows'&&boot.kind==='windows'&&record.boot.record===boot.record&&record.boot.time===boot.time;
        return same&&Number.isSafeInteger(record.pid)&&record.pid!>0&&absent(record.pid!);
    }});
}
