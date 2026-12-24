import {randomUUID} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,readdir,writeFile,appendFile,open,realpath,lstat,rename,rm,copyFile} from 'node:fs/promises';
import {join,dirname,isAbsolute,relative,sep} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {nextSequenceNumber} from '@laoban/filesystem';
import {withLocalFileLock} from '@laoban/filesystem/local';
import {Serial} from './index';
export {portableComponent,instanceLogPath,legacyInstanceLogPath,readableLogComponent,instanceLogName} from './index';
import type {SessionStore,InstanceLogStore,DocumentName,ByteOutput} from './index';

function child(root:string,path:string):string{
    const target=join(root,path),rel=relative(root,target);
    if(!rel||isAbsolute(path)||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))throw Error('Unsafe session path: '+path);
    return target;
}
function sessionDirectory(root:string,id:string):string{
    if(!/^[a-zA-Z0-9_-]+$/.test(id))throw Error('Invalid session ID: '+id);
    return child(root,id);
}
async function ordinaryFile(file:string){
    if(!(await lstat(file)).isFile())throw Error('Not an ordinary file: '+file);
}
async function writeBytes(handle:Awaited<ReturnType<typeof open>>,bytes:Uint8Array){
    let offset=0;
    while(offset<bytes.byteLength){
        const {bytesWritten}=await handle.write(bytes,offset,bytes.byteLength-offset,null);
        if(!bytesWritten)throw Error('Zero-byte log write');
        offset+=bytesWritten;
    }
}
export function localSessionStore(root:string,clock=()=>new Date()):SessionStore{
    const events=new Serial();
    return {
        allocate:async(command='run',started=clock())=>{
            await mkdir(root,{recursive:true});
            if(!(await lstat(root)).isDirectory())throw Error('Not an ordinary sessions directory: '+root);
            const prefix=started.toISOString().slice(0,10)+'-';
            const label=command.replace(/[^A-Za-z0-9_-]+/g,'-').replace(/^[-_]+|[-_]+$/g,'').slice(0,64)||'run';
            // Command suffix differs between processes, so reserve the daily
            // sequence under a common lock, not via a mkdir of the final name alone.
            return withLocalFileLock(join(root,'.allocate.lock'),async()=>{
                const id=prefix+nextSequenceNumber(prefix,await readdir(root),/^-[A-Za-z0-9_-]+$/)+'-'+label;
                await mkdir(join(root,id));
                return id;
            });
        },
        document:async(id:string,name:DocumentName,data:unknown)=>{
            if(!['session.json','plan.json','result.json'].includes(name))throw Error('Invalid session document');
            await writeFile(child(sessionDirectory(root,id),name),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
        },
        appendEvent:(id,event)=>events.run(()=>appendFile(child(sessionDirectory(root,id),'events.jsonl'),JSON.stringify(event)+'\n'))
    };
}
export function localInstanceLogStore(root:string):InstanceLogStore{
    const published=new Map<string,Set<string>>(),locks=new Map<string,Serial>();
    const source=(session:string,path:string)=>child(sessionDirectory(root,session),path);
    return {
        acquire:async(session,path)=>{
            const file=source(session,path);await mkdir(dirname(file),{recursive:true});
            const handle=await open(file,'wx');
            return {write:bytes=>writeBytes(handle,bytes),close:()=>handle.close(),
                replay:async(output:ByteOutput)=>{for await(const chunk of createReadStream(file))await output(chunk);}};
        },
        project:async(session,path,directory)=>{
            const file=source(session,path);
            await ordinaryFile(file); // validate before touching any previous .log
            const canonical=await realpath(directory),key=process.platform==='win32'?canonical.toLowerCase():canonical;
            const lock=locks.get(key)??new Serial();locks.set(key,lock);
            await lock.run(async()=>{
                const dest=join(canonical,'.log'),seen=published.get(session)??new Set<string>();published.set(session,seen);
                if(!seen.has(key)){
                    // Copy to same-directory temporary file; rename replaces the
                    // convenience projection only after a complete successful copy.
                    const temp=join(canonical,'.log-'+randomUUID()+'.tmp');
                    try{await copyFile(file,temp);await rename(temp,dest);seen.add(key);}
                    finally{await rm(temp,{force:true});}
                }else{
                    await ordinaryFile(dest);
                    await pipeline(createReadStream(file),createWriteStream(dest,{flags:'a'}));
                }
            });
        }
    };
}

export {localObservationStore,historyFileName,historyRelativePath} from "./observation-local";
