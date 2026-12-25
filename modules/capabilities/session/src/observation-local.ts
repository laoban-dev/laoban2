import {mkdir,appendFile,lstat} from 'node:fs/promises';
import {join,isAbsolute,posix,win32} from 'node:path';
import {mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {Serial,portableComponent} from './index';
import {decodeStatus,decodeProfile,validObservationSession} from './observation';
import type {Observation,ObservationStore,ObservationSource,StatusRecord,ProfileRecord} from './observation';
import {inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries} from '@laoban/filesystem/local';
import {readObservationFiles} from './observation-files';
import type {ObservationKind} from './observation-files';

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
const missing=(e:unknown)=>typeof e==='object'&&e!==null&&'code' in e&&e.code==='ENOENT';
async function ordinaryDirectory(path:string){
    await mkdir(path,{recursive:true});
    if(!(await lstat(path)).isDirectory())throw Error('Not an ordinary history directory: '+path);
}
// One process-local queue also covers multiple adapters in the same process.
const serial=new Serial();
/** One append-only JSONL per module/project. No cross-process locking;
 * separate CLI invocations may contend. The previous layouts stay readable. */
export function localObservationStore(root:string):ObservationStore&ObservationSource{
    if(!isAbsolute(root))throw Error('History publication directory must be absolute');
    const append=(kind:ObservationKind,record:Observation,ownerDirectory?:string)=>serial.run(async()=>{
        if(!validObservationSession(record.session))throw Error('Invalid observation session');
        const folder=join(root,kind),relative=historyRelativePath(record,ownerDirectory);
        await ordinaryDirectory(root);await ordinaryDirectory(folder);
        let parent=folder;
        for(const part of relative.split('/').slice(0,-1)){parent=join(parent,part);await ordinaryDirectory(parent);}
        const path=join(folder,relative);
        try{if(!(await lstat(path)).isFile())throw Error('Not an ordinary history file: '+path);}
        catch(e){if(!missing(e))throw e;}
        await appendFile(path,JSON.stringify(record)+'\n','utf8');
    });
    const read=<T extends Observation>(kind:ObservationKind,decode:(input:unknown)=>ErrorsOr<T>):Promise<ErrorsOr<readonly T[]>>=>serial.run(async()=>
        mapErrorsOr(await readObservationFiles({inspect:inspectLocalPath,list:readLocalDirectoryEntries,readBytes:readLocalBinaryFile},root,kind,decode),
            files=>files.flatMap(file=>file.records.map(line=>line.record))));
    return {
        appendStatus:(r:StatusRecord,ownerDirectory?:string)=>append('status',r,ownerDirectory),
        appendProfile:(r:ProfileRecord,ownerDirectory?:string)=>append('profile',r,ownerDirectory),
        readStatus:()=>read('status',decodeStatus),
        readProfile:()=>read('profile',decodeProfile)
    };
}
