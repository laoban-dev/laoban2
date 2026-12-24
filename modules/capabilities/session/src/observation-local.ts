import {mkdir,appendFile,readdir,readFile,lstat} from 'node:fs/promises';
import {join,isAbsolute,posix,win32} from 'node:path';
import {errors,value,isErrors,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {Serial,portableComponent} from './index';
import {withLocalFileLock} from '@laoban/filesystem/local';
import {decodeStatus,decodeProfile,validObservationSession} from './observation';
import type {Observation,ObservationStore,ObservationSource,StatusRecord,ProfileRecord} from './observation';

export function historyFileName(directory:string):string{
    const parts=directory.split('/').filter(p=>p!==''&&p!=='.');
    if(posix.isAbsolute(directory)||win32.parse(directory).root||parts.includes('..'))return '__external.jsonl';
    if(!parts.length)return '__root.jsonl';
    const name=parts.join('__')+'.jsonl';
    if(/[<>:"/\\|?*\x00-\x1f]/.test(name)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)||Buffer.byteLength(name)>200)return '__other.jsonl';
    return name;
}
/** New history uses a distinct namespace from old flat and session-sharded
 * imports. Directory names remain readable; escape ambiguous/reserved parts. */
const safePart=(part:string):string=>/^[a-zA-Z0-9_ @+.-]+$/.test(part)&&!/[.\s]$/.test(part)&&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)&&!/[.]jsonl$/i.test(part)&&Buffer.byteLength(part)<=160
    ?part:'~'+portableComponent(part);
export function historyRelativePath(record:Observation,ownerDirectory=record.directory):string{
    const workspace=record.attribution?.module===null;
    const parts=ownerDirectory.split('/').filter(p=>p!==''&&p!=='.');
    const external=posix.isAbsolute(ownerDirectory)||!!win32.parse(ownerDirectory).root||parts.includes('..');
    if(workspace&&!external&&!parts.length)return '__workspace.jsonl';
    const prefix=workspace?'by-project':'by-module';
    if(external)return prefix+'/~external/'+portableComponent(JSON.stringify(record.attribution?[record.attribution.project,record.attribution.module]:ownerDirectory))+'.jsonl';
    return prefix+'/'+(parts.length?parts.map(safePart).join('/'):'~root')+'.jsonl';
}
type Kind='status'|'profile';
const missing=(e:unknown)=>typeof e==='object'&&e!==null&&'code' in e&&e.code==='ENOENT';
async function directoryEntries(path:string){
    try{if(!(await lstat(path)).isDirectory())throw Error('Not an ordinary history directory: '+path);
        return (await readdir(path,{withFileTypes:true})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);}
    catch(e){if(missing(e))return [];throw e;}
}
async function ordinaryDirectory(path:string){
    await mkdir(path,{recursive:true});
    if(!(await lstat(path)).isDirectory())throw Error('Not an ordinary history directory: '+path);
}
/** One append-only JSONL per module/project, with per-file cooperative
 * locking across CLI processes. The previous layouts stay readable. */
export function localObservationStore(root:string):ObservationStore&ObservationSource{
    if(!isAbsolute(root))throw Error('History publication directory must be absolute');
    const serial=new Serial();
    const append=(kind:Kind,record:Observation,ownerDirectory?:string)=>serial.run(async()=>{
        if(!validObservationSession(record.session))throw Error('Invalid observation session');
        const folder=join(root,kind),relative=historyRelativePath(record,ownerDirectory);
        await ordinaryDirectory(root);await ordinaryDirectory(folder);
        let parent=folder;
        for(const part of relative.split('/').slice(0,-1)){parent=join(parent,part);await ordinaryDirectory(parent);}
        const path=join(folder,relative);
        await withLocalFileLock(path+'.lock',async()=>{
            try{if(!(await lstat(path)).isFile())throw Error('Not an ordinary history file: '+path);}
            catch(e){if(!missing(e))throw e;}
            await appendFile(path,JSON.stringify(record)+'\n','utf8');
        });
    });
    const read=<T extends Observation>(kind:Kind,decode:(input:unknown)=>ErrorsOr<T>):Promise<ErrorsOr<readonly T[]>>=>serial.run(async()=>{
        const problems:string[]=[],records:T[]=[],seen=new Set<string>();
        const folder=join(root,kind);
        async function snapshot(path:string,shard?:string){
            try{
                if(!(await lstat(path)).isFile())throw Error('Not an ordinary history file');
                const rows=new TextDecoder('utf-8',{fatal:true}).decode(await readFile(path)).split('\n');
                if(rows.at(-1)==='')rows.pop();
                for(const [index,row] of rows.entries()){
                    const context=path+':'+(index+1)+': ';
                    try{
                        const parsed=decode(JSON.parse(row));
                        if(isErrors(parsed)){problems.push(...parsed.errors.map(e=>context+e));continue;}
                        const r=parsed.value,key=JSON.stringify([r.session,r.instance]);
                        if(shard!==undefined&&r.session!==shard){problems.push(context+'Observation session does not match shard');continue;}
                        if(seen.has(key)){problems.push(context+'Duplicate '+kind+' observation: '+key);continue;}
                        seen.add(key);records.push(r);
                    }catch(e){problems.push(context+(e instanceof Error?e.message:String(e)));}
                }
            }catch(e){problems.push(...makeErrorFromException('Read '+kind+' history '+path,e).errors);}
        }
        try{
            for(const entry of await directoryEntries(folder)){
                const path=join(folder,entry.name);
                if(entry.name==='by-module'||entry.name==='by-project'){
                    const walk=async(directory:string):Promise<void>=>{
                        for(const child of await directoryEntries(directory)){
                            const childPath=join(directory,child.name);
                            if(child.name.endsWith('.jsonl'))await withLocalFileLock(childPath+'.lock',()=>snapshot(childPath));
                            else if(child.isDirectory())await walk(childPath);
                            else if(child.isSymbolicLink()&&!child.name.endsWith('.lock'))problems.push('Not an ordinary history path: '+childPath);
                        }
                    };
                    await walk(path);
                }
                else if(entry.name==='__workspace.jsonl')await withLocalFileLock(path+'.lock',()=>snapshot(path));
                else if(entry.name.endsWith('.jsonl'))await snapshot(path);
                else if(validObservationSession(entry.name)){
                    if(!entry.isDirectory()){problems.push('Not an ordinary history shard: '+path);continue;}
                    for(const file of await directoryEntries(path))if(file.name.endsWith('.jsonl'))await snapshot(join(path,file.name),entry.name);
                }
            }
        }catch(e){problems.push(...makeErrorFromException('Read '+kind+' history '+folder,e).errors);}
        return problems.length?errors(...problems):value(records);
    });
    return {
        appendStatus:(r:StatusRecord,ownerDirectory?:string)=>append('status',r,ownerDirectory),
        appendProfile:(r:ProfileRecord,ownerDirectory?:string)=>append('profile',r,ownerDirectory),
        readStatus:()=>read('status',decodeStatus),
        readProfile:()=>read('profile',decodeProfile)
    };
}
