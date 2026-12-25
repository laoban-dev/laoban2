import {errors,value,isErrors,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {validObservationSession} from './observation';
import type {Observation} from './observation';
import type {SessionHistoryAccess} from './session-history';

export type ObservationKind='status'|'profile';
export interface ObservationLine<T extends Observation>{readonly record:T;readonly row:string}
export interface ObservationFile<T extends Observation>{readonly path:string;readonly text:string;readonly records:readonly ObservationLine<T>[]}
async function directoryEntries(access:SessionHistoryAccess,path:string){
    const kind=await access.inspect(path);
    if(kind===undefined)return [];
    if(kind!=='directory')throw Error('Not an ordinary history directory: '+path);
    return [...await access.list(path)].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
}
/** The same validated raw snapshots serve history queries and retention.
 * Preserve original rows so compaction does not reserialize retained records. */
export async function readObservationFiles<T extends Observation>(access:SessionHistoryAccess,root:string,kind:ObservationKind,decode:(input:unknown)=>ErrorsOr<T>):Promise<ErrorsOr<readonly ObservationFile<T>[]>>{
        const problems:string[]=[],files:ObservationFile<T>[]=[],seen=new Set<string>();
        const folder=access.paths.join(root,kind);
        async function snapshot(path:string,shard?:string){
            try{
                if(await access.inspect(path)!=='file')throw Error('Not an ordinary history file');
                const text=new TextDecoder('utf-8',{fatal:true}).decode(await access.readBytes(path));
                const rows=text.split('\n'),records:ObservationLine<T>[]=[];
                if(rows.at(-1)==='')rows.pop();
                for(const [index,row] of rows.entries()){
                    const context=path+':'+(index+1)+': ';
                    try{
                        const parsed=decode(JSON.parse(row));
                        if(isErrors(parsed)){problems.push(...parsed.errors.map(e=>context+e));continue;}
                        const r=parsed.value,key=JSON.stringify([r.session,r.instance]);
                        if(shard!==undefined&&r.session!==shard){problems.push(context+'Observation session does not match shard');continue;}
                        if(seen.has(key)){problems.push(context+'Duplicate '+kind+' observation: '+key);continue;}
                        seen.add(key);records.push({record:r,row});
                    }catch(e){problems.push(context+(e instanceof Error?e.message:String(e)));}
                }
                files.push({path,text,records});
            }catch(e){problems.push(...makeErrorFromException('Read '+kind+' history '+path,e).errors);}
        }
        try{
            for(const entry of await directoryEntries(access,folder)){
                const path=access.paths.join(folder,entry.name);
                if(entry.name==='by-module'||entry.name==='by-project'){
                    const walk=async(directory:string):Promise<void>=>{
                        for(const child of await directoryEntries(access,directory)){
                            const childPath=access.paths.join(directory,child.name);
                            if(child.name.endsWith('.jsonl'))await snapshot(childPath);
                            else if(child.kind==='directory')await walk(childPath);
                            else if(child.kind==='symlink'&&!child.name.endsWith('.lock'))problems.push('Not an ordinary history path: '+childPath);
                        }
                    };
                    await walk(path);
                }
                else if(entry.name.endsWith('.jsonl'))await snapshot(path);
                else if(validObservationSession(entry.name)){
                    if(entry.kind!=='directory'){problems.push('Not an ordinary history shard: '+path);continue;}
                    for(const file of await directoryEntries(access,path))if(file.name.endsWith('.jsonl'))await snapshot(access.paths.join(path,file.name),entry.name);
                }
            }
        }catch(e){problems.push(...makeErrorFromException('Read '+kind+' history '+folder,e).errors);}
        return problems.length?errors(...problems):value(files);
}
