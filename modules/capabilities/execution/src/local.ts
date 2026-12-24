import {spawn} from 'node:child_process';
import {createReadStream,constants} from 'node:fs';
import {mkdir,rmdir,unlink,copyFile,open} from 'node:fs/promises';
import {inspectLocalPath,inspectLocalTarget,readLocalDirectoryEntries} from 'laoban-filesystem/local';
import {errors,value,makeErrorFromException,valueOrThrow} from 'laoban-errors';
import {createExecutorRegistry,shellExecutor} from './index.js';
import {fileExecutor} from './file.js';
import type {FileAccess} from './file.js';
import type {ShellRunner,Executor,OutputSink,ExecutionResult} from './index.js';
import type {ErrorsOr} from 'laoban-errors';

/** Use the host shell with explicit child cwd, closed stdin, both output
 * streams drained concurrently. No process-global cwd or command rewriting. */
export const nativeShellRunner:ShellRunner=(request,sink)=>new Promise<ErrorsOr<ExecutionResult>>(resolve=>{
    let failure:ErrorsOr<ExecutionResult>|undefined;
    try{
        const child=spawn(request.command,{cwd:request.directory,shell:true,stdio:['ignore','pipe','pipe']});
        child.on('error',error=>{failure=makeErrorFromException('Launch shell',error);});
        const emit=(channel:'stdout'|'stderr',content:Buffer)=>{
            if(failure)return;
            try{sink({channel,content});}catch(error){failure=makeErrorFromException('Publish shell output',error);}
        };
        child.stdout.on('data',(chunk:Buffer)=>emit('stdout',chunk));
        child.stderr.on('data',(chunk:Buffer)=>emit('stderr',chunk));
        child.on('close',(code,signal)=>resolve(failure??(code===null?errors('Shell terminated by '+signal):value({kind:'exited',code}))));
    }catch(error){resolve(makeErrorFromException('Launch shell',error));}
});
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
    for await(const chunk of createReadStream(path,{start}))sink({channel:'stdout',content:chunk as Buffer});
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
