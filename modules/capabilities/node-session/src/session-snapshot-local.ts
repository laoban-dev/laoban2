import {randomUUID} from 'node:crypto';
import {lstat,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import type {RenameFile} from '@laoban/filesystem';
import type {SessionHistorySnapshotStore} from '@laoban/session';

async function inspect(path:string){
    try{return await lstat(path,{bigint:true});}
    catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}
}
const identity=(stat:Awaited<ReturnType<typeof inspect>>)=>stat?.isDirectory()?`${stat.dev}:${stat.ino}:${stat.birthtimeNs}`:undefined;
/** A disposable, atomically replaced projection. Never follow a cache link or
 * recreate a directory removed by clean after an acquisition began. */
export function localSessionHistorySnapshotStore(rename:RenameFile):SessionHistorySnapshotStore{
    return {open:async root=>{
        const marker=join(root,'.laoban'),cache=join(marker,'cache'),file=join(cache,'session-history.json');
        if(!(await inspect(marker))?.isDirectory())return undefined;
        try{await mkdir(cache);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
        const generation=identity(await inspect(cache));
        if(generation===undefined)return undefined;
        const existing=await inspect(file);
        if(existing&&!existing.isFile())return undefined;
        let snapshot:unknown;
        if(existing){
            try{snapshot=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readFile(file)));}
            catch{/* A corrupt or unreadable cache is a cold acquisition. */}
        }
        const current=async()=> (await inspect(marker))?.isDirectory()&&identity(await inspect(cache))===generation;
        return {snapshot,publish:async next=>{
            if(!await current())return;
            const temp=join(cache,'session-history-'+randomUUID()+'.tmp');
            try{
                await writeFile(temp,JSON.stringify(next)+'\n',{flag:'wx'});
                const target=await inspect(file);
                if(await current()&&(!target||target.isFile()))await rename(temp,file);
            }finally{await rm(temp,{force:true}).catch(()=>undefined);}
        }};
    }};
}
