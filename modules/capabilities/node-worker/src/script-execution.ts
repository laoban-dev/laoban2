import {mkdir,open,readFile,readdir,writeFile,copyFile,appendFile,rm,realpath,lstat} from 'node:fs/promises';
import {constants,createReadStream,createWriteStream,writeFileSync} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {join,dirname,relative,isAbsolute,sep,resolve,basename} from 'node:path';
import type {Jcl,JobResult} from '@laoban/worker';

const missing=(error:unknown)=>(error as NodeJS.ErrnoException)?.code==='ENOENT';
async function files(root:string,prefix=''):Promise<string[]>{
    try{
        const entries=await readdir(join(root,prefix),{withFileTypes:true});
        const result:string[]=[];
        for(const e of entries){
            if(e.name==='.active'||e.name==='.projection')continue;
            const path=join(prefix,e.name);
            if(e.isDirectory())result.push(...await files(root,path));
            else if(e.isFile())result.push(path);
        }
        return result;
    }catch(e){if(missing(e))return [];throw e;}
}
async function copyTree(source:string,target:string,exclusive:boolean){
    for(const path of await files(source)){
        const destination=join(target,path);
        await mkdir(dirname(destination),{recursive:true});
        await copyFile(join(source,path),destination,exclusive?constants.COPYFILE_EXCL:0);
    }
}
// Session files are immutable or append-only during execution. Relay only
// new bytes; copy the final complete versions after the invocation has completed.
async function relaySession(source:string,target:string){
    for(const path of await files(source)){
        const origin=join(source,path),destination=join(target,path);
        const end=(await lstat(origin)).size;
        let start=0;
        try{start=(await lstat(destination)).size;}catch(e){if(!missing(e))throw e;}
        if(start>end){await copyFile(origin,destination);continue;}
        if(start===end)continue;
        await mkdir(dirname(destination),{recursive:true});
        await pipeline(createReadStream(origin,{start,end:end-1}),createWriteStream(destination,{flags:'a'}));
    }
}
async function inside(root:string,path:string){
    const target=await realpath(resolve(root,path)),offset=relative(root,target);
    if(isAbsolute(offset)||offset==='..'||offset.startsWith('..'+sep))throw Error('Worker directory escapes checkout');
    return target;
}
const kinds=['status','profile'] as const;
async function observationOffsets(root:string){
    const offsets=new Map<string,number>();
    for(const kind of kinds)for(const file of await files(join(root,kind))){
        const path=join(kind,file);offsets.set(path,(await lstat(join(root,path))).size);
    }
    return offsets;
}
async function publishObservations(root:string,target:string,offsets:Map<string,number>){
    for(const kind of kinds)for(const file of await files(join(root,kind))){
        if(!file.endsWith('.jsonl'))continue;
        const path=join(kind,file),bytes=await readFile(join(root,path)),offset=offsets.get(path)??0;
        if(bytes.length<offset)throw Error('Worker observation history was truncated: '+path);
        if(bytes.length===offset)continue;
        const dest=join(target,path);
        await mkdir(dirname(dest),{recursive:true});await writeFile(dest,bytes.subarray(offset),{flag:'wx'});
    }
}
/** The composition root supplies the already loaded application. The adapter
 * owns the checkout, job output and evidence, never the command implementation. */
export interface WorkerLaunchContext {
    readonly cwd:string;
    readonly session:{readonly session:string;readonly root:string;readonly rootCommand:string;readonly parentInstance:string};
}
export interface WorkerLaunchOutput {
    readonly writeOut:(text:string)=>void;
    readonly writeErr:(text:string)=>void;
    readonly writeBytes:(bytes:Uint8Array)=>void|Promise<void>;
}
export type WorkerScriptLauncher=(args:readonly string[],output:WorkerLaunchOutput,context:WorkerLaunchContext)=>Promise<number>;

/** Execute in a fresh invocation context, using the running worker's application.
 * JCL retains independent snapshots; publish the final result only after copying. */
export async function executeWorkerScript(jcl:Jcl,job:string,repository:string,
    runtime:unknown,launch:WorkerScriptLauncher,head:(directory:string)=>Promise<string>,clean?:()=>Promise<boolean>):Promise<JobResult>{
    const script=jcl.script;
    if(!script)throw Error('Missing worker script invocation');
    const root=await realpath(repository),workspace=await inside(root,script.workspace),cwd=await inside(root,script.directory);
    const marker=join(workspace,'.laoban'),session=join(marker,'sessions',script.session);
    const output=join(job,'console.log'),evidence=join(job,'evidence'),config=join(job,'runtime.json');
    await mkdir(join(marker,'sessions'),{recursive:true});
    // Do not overwrite any previous session. This cache is owned by one worker.
    await mkdir(session);
    try{
        await writeFile(join(session,'.active'),'active\n',{flag:'wx'});
        const offsets=await observationOffsets(marker);
        await writeFile(config,JSON.stringify(runtime)+'\n',{flag:'wx'});
        const log=await open(output,'wx');
        let completion:PromiseSettledResult<number>;
        try{
            if(clean&&!await clean())throw Error('Worker checkout is not clean before script');
            // Text and raw bytes share the same ordered sink. No process-wide
            // cwd, environment or stdout changes, even for nested invocations.
            const write=(data:string|Uint8Array)=>writeFileSync(log.fd,data);
            const scope={cwd,session:{session:script.session,root:workspace,
                rootCommand:script.rootCommand,parentInstance:'environment-worker'}};
            const invocation=Promise.resolve().then(()=>launch(
                ['script',script.name,'--local','--runtime-config',config,...jcl.args.slice(1)],
                {writeOut:write,writeErr:write,writeBytes:write},scope));
            let done=false;
            // Observe rejection as a settlement so final evidence is copied
            // before the worker lifecycle translates the unexpected exception.
            const completed=Promise.allSettled([invocation]).then(([outcome])=>{done=true;return outcome;});
            // Keep partial logs independently of the private repository. The
            // final copy follows completion of all invocation output.
            let snapshotError:unknown;
            while(!done){
                try{await relaySession(session,join(evidence,'session'));}catch(e){snapshotError=e;}
                await Promise.race([completed,new Promise(resolve=>setTimeout(resolve,500))]);
            }
            completion=await completed;
            if(snapshotError)await appendFile(output,'Intermediate evidence snapshot failed: '+String(snapshotError)+'\n');
        }finally{await log.close();}
        await copyTree(session,join(evidence,'session'),false);
        await publishObservations(marker,evidence,offsets);
        if(completion.status==='rejected')throw completion.reason;
        const code=completion.value;
        const unchanged=await head(repository)===jcl.sha&&(!clean||await clean());
        // Locate the invocation by its parent membership and request, not a
        // command-derived filename or an assumed allocation sequence.
        const records=await Promise.all((await files(join(session,'invocations')))
            .filter(path=>basename(path)==='invocation.json')
            .map(async path=>{
                const dir=join(session,'invocations',dirname(path));
                const metadata=JSON.parse(await readFile(join(dir,'invocation.json'),'utf8')) as {parentInstance?:unknown;invocation?:{request?:{name?:unknown}}};
                if(metadata.parentInstance!=='environment-worker'||metadata.invocation?.request?.name!==script.name)return undefined;
                try{return JSON.parse(await readFile(join(dir,'result.json'),'utf8')) as {succeeded?:unknown};}
                catch(e){if(!missing(e))throw e;return undefined;}
            }));
        const matching=records.filter(record=>record!==undefined);
        if(matching.length!==1||matching[0]?.succeeded!==(code===0))
            return {status:'failed',reason:'Worker '+script.name+' did not record a matching invocation result (exit '+String(code)+')'};
        const proof=unchanged?{revision:jcl.sha}:{};
        return code===0?{status:'succeeded',...proof}:{status:'failed',reason:'Worker '+script.name+' exited '+String(code),...proof};
    }finally{await rm(session,{recursive:true,force:true});}
}

/** One reader per offer, incremental bytes (including split UTF-8 sequences). */
export function workerConsole(output:(text:string)=>void,raw=false){
    let offset=0,pending='';const decoder=new TextDecoder();
    const emit=(text:string,final=false)=>{
        if(raw){if(text)output(text);return;}
        pending+=text;
        for(;;){const newline=pending.indexOf('\n');if(newline<0)break;
            const line=pending.slice(0,newline+1);pending=pending.slice(newline+1);
            output(line.startsWith('Failure report: ')?'Worker-local '+line:line);
        }
        if(final||pending.length>65536){output(pending);pending='';}
    };
    return {poll:async(job:string)=>{
        try{
            const file=await open(join(job,'console.log'),'r');
            try{
                const buffer=Buffer.alloc(65536);
                const end=(await file.stat()).size;
                while(offset<end){
                    const {bytesRead}=await file.read(buffer,0,Math.min(buffer.length,end-offset),offset);
                    if(!bytesRead)break;
                    offset+=bytesRead;emit(decoder.decode(buffer.subarray(0,bytesRead),{stream:true}));
                }
            }finally{await file.close();}
            return true;
        }catch(e){if(!missing(e))throw e;return false;}
    },flush:()=>emit(decoder.decode(),true)};
}

/** Import only the selected JCL's session and newly appended observations.
 * Parent metadata/result belongs solely to the initiating invocation. */
export async function importWorkerEvidence(job:string,marker:string,session:string):Promise<string|undefined>{
    const source=join(job,'evidence'),destination=join(marker,'sessions',session);
    await copyTree(join(source,'session'),destination,true);
    const label='worker-'+basename(job);
    try{await copyFile(join(job,'console.log'),join(destination,label+'.log'),constants.COPYFILE_EXCL);}
    catch(e){if(!missing(e))throw e;}
    await copyFile(join(job,'jcl.json'),join(destination,label+'.json'),constants.COPYFILE_EXCL);
    for(const kind of kinds)for(const path of await files(join(source,kind))){
        if(!path.endsWith('.jsonl'))continue;
        const target=join(marker,kind,path);
        await mkdir(dirname(target),{recursive:true});
        const content=await readFile(join(source,kind,path),'utf8');
        for(const line of content.split('\n').filter(Boolean)){
            const record=JSON.parse(line);
            if(record.session!==session)throw Error('Worker returned observations for a different session');
            await appendFile(target,line+'\n','utf8');
        }
    }
    const reports=(await files(destination)).filter(path=>/^laoban-failure-.*\.md$/.test(path.split(sep).at(-1)??''));
    return reports.length?join(destination,reports[0]!):undefined;
}
