import type {LocalFileAccess} from '@laoban/config-discovery';
import {sameObservation} from './migration-convert';

const listingKey=(entries:readonly {name:string;kind:string}[])=>JSON.stringify(entries.map(e=>[e.name,e.kind]).sort((a,b)=>a[0]!.localeCompare(b[0]!)));

/** Record native inputs once for a migration preflight; recheck them before
 * the first mutation. Do not treat this as a filesystem transaction or lock. */
export function captureMigrationFiles(files:LocalFileAccess){
    const list=files.readDirectoryEntries;
    if(!list)throw Error('Migration requires directory listing support');
    const reads=new Map<string,Promise<Uint8Array>>(),listings=new Map<string,ReturnType<typeof list>>();
    const snapshot:LocalFileAccess={...files,
        readBytes:path=>{
            let pending=reads.get(path);
            if(!pending){pending=files.readBytes(path).then(b=>new Uint8Array(b));reads.set(path,pending);}
            return pending.then(b=>new Uint8Array(b));
        },
        readDirectoryEntries:path=>{
            let pending=listings.get(path);
            if(!pending){pending=list(path).then(entries=>entries.map(e=>({...e})));listings.set(path,pending);}
            return pending;
        }
    };
    const verifyUnchanged=async()=>{
        for(const [path,before] of listings)
            if(await (files.inspectEntry??files.inspect)(path)!=='directory'||listingKey(await before)!==listingKey(await list(path)))
                throw Error('Migration plan is stale: directory changed: '+path);
        for(const [path,before] of reads)
            if(await (files.inspectEntry??files.inspect)(path)!=='file'||
                !sameObservation({kind:'file',bytes:await before},{kind:'file',bytes:await files.readBytes(path)}))
                throw Error('Migration plan is stale: source changed: '+path);
    };
    return {files:snapshot,verifyUnchanged};
}
