import {spawn} from 'node:child_process';
import {createReadStream,constants} from 'node:fs';
import {mkdir,rmdir,unlink,copyFile,open} from 'node:fs/promises';
import {inspectLocalPath,inspectLocalTarget,readLocalDirectoryEntries} from '@laoban/filesystem/local';
import {errors,value,makeErrorFromException,valueOrThrow} from '@laoban/errors';
import {createExecutorRegistry,shellExecutor} from './index';
import {fileExecutor} from './file';
import type {FileAccess} from './file';
import type {ShellRunner,Executor,OutputSink,ExecutionResult} from './index';
import type {ErrorsOr} from '@laoban/errors';

/** Use the host shell with explicit child cwd, closed stdin, both output
 * streams drained concurrently. No process-global cwd or command rewriting. */
export const nativeShellRunner:ShellRunner=async(request,sink)=>{
    try{
        const child=spawn(request.command,{cwd:request.directory,...(request.env?{env:{...process.env,...request.env}}:{}),shell:true,stdio:['ignore','pipe','pipe']});
        let failure:ErrorsOr<ExecutionResult>|undefined;
        const closed=new Promise<ErrorsOr<ExecutionResult>>(resolve=>{
            child.on('error',error=>{failure=makeErrorFromException('Launch shell',error);});
            child.on('close',(code,signal)=>resolve(code===null?errors('Shell terminated by '+signal):value({kind:'exited',code})));
        });
        // At most one pending chunk per pipe; serialize sink calls, drain both
        // streams even if publication fails, and wait for all output before returning.
        let pending=Promise.resolve();
        const drain=async(channel:'stdout'|'stderr',stream:NodeJS.ReadableStream)=>{
            try{
                for await(const content of stream){
                    pending=pending.then(async()=>{
                        if(!failure)try{await sink({channel,content:Buffer.from(content)});}
                        catch(error){failure=makeErrorFromException('Publish shell output',error);}
                    });
                    await pending;
                }
            }catch(error){failure=makeErrorFromException('Read shell output',error);}
        };
        const [result]=await Promise.all([closed,drain('stdout',child.stdout),drain('stderr',child.stderr)]);
        return failure??result;
    }catch(error){return makeErrorFromException('Launch shell',error);}
};
async function readOutput(path:string,sink:OutputSink,tail?:number):Promise<void>{
    let start=0;
    if(tail!==undefined){
        if(!tail)return;
        const file=await open(path,'r');
        try{
            let position=(await file.stat()).size,lines=0,first=true,found=false;
            const buffer=Buffer.alloc(64*1024);
            while(position>0&&!found){
                const size=Math.min(position,buffer.length);position-=size;
                const {bytesRead}=await file.read(buffer,0,size,position);
                for(let i=bytesRead-1;i>=0;i--){
                    const newline=buffer[i]===10;
                    if(newline&&!first&&++lines===tail){start=position+i+1;found=true;break;}
                    first=false;
                }
            }
        }finally{await file.close();}
    }
    for await(const chunk of createReadStream(path,{start}))await sink({channel:'stdout',content:chunk as Buffer});
}
export const nativeFileAccess:FileAccess={
    inspect:inspectLocalPath,list:readLocalDirectoryEntries,mkdir:async path=>{await mkdir(path);},
    remove:async(path,kind)=>{if(kind==='directory')await rmdir(path);else await unlink(path);},
    copy:async(source,target)=>{await copyFile(source,target,constants.COPYFILE_EXCL);},
    read:readOutput
};
export const nativeExecutors=()=>valueOrThrow(createExecutorRegistry(new Map<string,Executor>([
    ['shell',shellExecutor(async path=>await inspectLocalTarget(path)==='directory',nativeShellRunner)],
    ['file',fileExecutor(nativeFileAccess)]
])));
