import {randomUUID,createHash} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,readdir,writeFile,appendFile,open,realpath,lstat,rm,readFile} from 'node:fs/promises';
import {join,dirname,isAbsolute,relative,sep} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {nextSequenceNumber} from '@laoban/filesystem';
import type {RenameFile} from '@laoban/filesystem';
import {createSerial} from '@laoban/session';
import type {SessionStore,InstanceLogStore,DocumentName,ByteOutput,Serial} from '@laoban/session';

function child(root:string,path:string):string{
    const target=join(root,path),rel=relative(root,target);
    if(!rel||isAbsolute(path)||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))throw Error('Unsafe session path: '+path);
    return target;
}
function sessionDirectory(root:string,id:string):string{
    if(!/^[a-zA-Z0-9_-]+$/.test(id))throw Error('Invalid session ID: '+id);
    return child(root,id);
}
async function ordinaryDirectory(path:string){
    if(!(await lstat(path)).isDirectory())throw Error('Not an ordinary directory: '+path);
}
const missing=(e:unknown)=>(e as NodeJS.ErrnoException).code==='ENOENT';
const commandLabel=(command:string)=>command.replace(/[^A-Za-z0-9_-]+/g,'-').replace(/^[-_]+|[-_]+$/g,'').slice(0,40)||'run';
async function reserve(directory:string,label:string){
    await mkdir(directory,{recursive:true});await ordinaryDirectory(directory);
    for(;;){
        const id=nextSequenceNumber('',await readdir(directory),/^-[A-Za-z0-9_-]+$/)+'-'+label;
        try{await mkdir(join(directory,id));return id;}
        catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    }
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
    const events=createSerial();
    return {
        allocate:async(command='run',started=clock())=>{
            await mkdir(root,{recursive:true});
            if(!(await lstat(root)).isDirectory())throw Error('Not an ordinary sessions directory: '+root);
            const prefix=started.toISOString().slice(0,10)+'-';
            const label=command.replace(/[^A-Za-z0-9_-]+/g,'-').replace(/^[-_]+|[-_]+$/g,'').slice(0,64)||'run';
            // Reserve the final session directory atomically. Different commands
            // may share a number during a race, but full session IDs stay unique.
            for(;;){
                const id=prefix+nextSequenceNumber(prefix,await readdir(root),/^-[A-Za-z0-9_-]+$/)+'-'+label;
                try{await mkdir(join(root,id));return id;}
                catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
            }
        },
        writeFailureReport:async(id,invocationId,markdown)=>{
            await ordinaryDirectory(root);
            let directory=sessionDirectory(root,id);
            await ordinaryDirectory(directory);
            if(invocationId){
                directory=join(directory,'invocations');await ordinaryDirectory(directory);
                directory=sessionDirectory(directory,invocationId);await ordinaryDirectory(directory);
            }
            const path=join(directory,'laoban-failure-'+id+(invocationId?'-'+invocationId:'')+'.md');
            await writeFile(path,markdown,{flag:'wx'});
            return path;
        },
        activate:async id=>{
            await writeFile(join(sessionDirectory(root,id),'.active'),'active\n',{flag:'wx'});
        },
        deactivate:id=>rm(join(sessionDirectory(root,id),'.active'),{force:true}),
        join:async(parent,command)=>{
            await ordinaryDirectory(root);
            const session=sessionDirectory(root,parent.session);
            await ordinaryDirectory(session);
            await ordinaryFile(join(session,'.active'));
            try{await lstat(join(session,'result.json'));throw Error('Session already completed: '+parent.session);}
            catch(e){if(!missing(e))throw e;}
            const directory=join(session,'invocations');
            const id=await reserve(directory,commandLabel(command)),dir=join(directory,id);
            const queue=createSerial();
            return {id,document:async(name,data)=>{
                if(!['session.json','plan.json','result.json'].includes(name))throw Error('Invalid invocation document');
                await writeFile(join(dir,name==='session.json'?'invocation.json':name),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
            },appendEvent:event=>queue.run(()=>appendFile(join(dir,'events.jsonl'),JSON.stringify(event)+'\n'))};
        },
        document:async(id:string,name:DocumentName,data:unknown)=>{
            if(!['session.json','plan.json','result.json'].includes(name))throw Error('Invalid session document');
            await writeFile(child(sessionDirectory(root,id),name),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
        },
        appendEvent:(id,event)=>events.run(()=>appendFile(child(sessionDirectory(root,id),'events.jsonl'),JSON.stringify(event)+'\n'))
    };
}
export function localInstanceLogStore(root:string,renameFile:RenameFile):InstanceLogStore{
    const locks=new Map<string,Serial>();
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
            const lock=locks.get(key)??createSerial();locks.set(key,lock);
            await lock.run(async()=>{
                const dest=join(canonical,'.log');
                // Completed log references are immutable. Separate processes reserve
                // entries atomically; no locks or concurrent appends to .log.
                const journal=join(sessionDirectory(root,session),'logs','.projection',createHash('sha256').update(key).digest('hex'));
                const entry=await reserve(journal,'log');
                const pending=join(journal,entry,'pending'),ready=join(journal,entry,'path.json');
                await writeFile(pending,JSON.stringify(path),{flag:'wx'});await renameFile(pending,ready);
                const snapshot=async()=>{
                    const entries=(await readdir(journal)).filter(n=>/^\d+-log$/.test(n))
                        .sort((a,b)=>BigInt(a.split('-')[0]!)<BigInt(b.split('-')[0]!)?-1:1);
                    const complete:{id:string;path:string}[]=[];
                    for(const id of entries){
                        try{complete.push({id,path:JSON.parse(await readFile(join(journal,id,'path.json'),'utf8'))});}
                        catch(e){if(!missing(e))throw e;}
                    }
                    return complete;
                };
                // A slower writer must not replace a newer projection permanently.
                // Recheck after publication and retry if another log became ready.
                for(;;){
                    const entries=await snapshot(),temp=join(canonical,'.log-'+randomUUID()+'.tmp');
                    try{
                        await writeFile(temp,'',{flag:'wx'});
                        for(const item of entries){
                            const input=source(session,item.path);await ordinaryFile(input);
                            await pipeline(createReadStream(input),createWriteStream(temp,{flags:'a'}));
                        }
                        await renameFile(temp,dest);
                    }finally{await rm(temp,{force:true});}
                    if((await snapshot()).length===entries.length)break;
                }
            });
        }
    };
}

export {localObservationStore,historyFileName,historyRelativePath} from "./observation-local";

export * from './log-paths';
export * from './process-session';
