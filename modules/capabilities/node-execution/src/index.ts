import {spawn,exec} from 'node:child_process';
import {join,relative,isAbsolute,sep} from 'node:path';
import {tmpdir,availableParallelism} from 'node:os';
import {parseEnv,isDeepStrictEqual} from 'node:util';
import {createReadStream,constants} from 'node:fs';
import {mkdir,rmdir,unlink,copyFile,open,readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import type {InspectPath,PathOperations,ReadDirectoryEntries} from '@laoban/filesystem';
import {errors,value,makeErrorFromException,valueOrThrow} from '@laoban/errors';
import {createExecutorRegistry,shellExecutor,fileExecutor} from '@laoban/execution';
import {npmPrepareExecutor} from './publication';
import type {FileAccess,ShellRunner,Executor,CommandCapacity,OutputSink,OutputChunk,ExecutionResult} from '@laoban/execution';
import type {ErrorsOr} from '@laoban/errors';

/** A fixed, bounded host probe (including Windows .cmd shims). Do not execute
 * project scripts or ask Corepack/pnpm to download or pin another version. */
export const nativePnpmVersion=(environment:Readonly<NodeJS.ProcessEnv>=process.env):Promise<string|undefined>=>new Promise(resolve=>{
    exec('pnpm --version',{timeout:10000,maxBuffer:16384,windowsHide:true,env:{...environment,
        COREPACK_ENABLE_NETWORK:'0',COREPACK_ENABLE_AUTO_PIN:'0',COREPACK_ENABLE_PROJECT_SPEC:'0',
        npm_config_manage_package_manager_versions:'false',npm_config_package_manager_strict:'false'}},
    (error,stdout)=>resolve(error?undefined:stdout.trim()));
});

/** Interpret only complete, absolute workspace membership from pnpm's JSON. */
export function parseWorkspaceSelectionDirectories(directory:string,stdout:string):readonly string[]|undefined{
    try{
        const input:unknown=JSON.parse(stdout);
        if(!Array.isArray(input)||!input.length)return undefined;
        const directories:string[]=[];
        for(const item of input as readonly unknown[]){
            if(typeof item!=='object'||item===null||!('path' in item)||typeof item.path!=='string'||!isAbsolute(item.path))return undefined;
            const path=relative(directory,item.path).split(sep).join('/')||'.';
            if(isAbsolute(path)||path==='..'||path.startsWith('../'))return undefined;
            directories.push(path);
        }
        return [...new Set(directories)].sort();
    }catch{return undefined;}
}

/** Native workspace membership, not an inference from Laoban markers.
 * A failed or malformed read-only probe means inclusion filters only.
 * Explicit child environment injection permits isolated native tests without
 * starting another Node process or changing process.env. */
export async function nativeWorkspaceSelectionDirectories(directory:string,environment:Readonly<NodeJS.ProcessEnv>=process.env):Promise<readonly string[]|undefined>{
    try{await readFile(join(directory,'pnpm-workspace.yaml'));}catch{return undefined;}
    return new Promise(resolve=>{
        exec('pnpm -r list --depth -1 --json',{cwd:directory,timeout:10000,maxBuffer:4*1024*1024,windowsHide:true,
            env:{...environment,COREPACK_ENABLE_NETWORK:'0',COREPACK_ENABLE_AUTO_PIN:'0',COREPACK_ENABLE_PROJECT_SPEC:'0',
                npm_config_offline:'true',npm_config_manage_package_manager_versions:'false',npm_config_package_manager_strict:'false'}},
        (error,stdout)=>resolve(error?undefined:parseWorkspaceSelectionDirectories(directory,stdout)));
    });
}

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
export const nativeFileAccess=(paths:PathOperations,inspectLocalPath:InspectPath,readLocalDirectoryEntries:ReadDirectoryEntries):FileAccess=>({
    paths,inspect:inspectLocalPath,list:readLocalDirectoryEntries,mkdir:async path=>{await mkdir(path);},
    remove:async(path,kind)=>{if(kind==='directory')await rmdir(path);else await unlink(path);},
    copy:async(source,target)=>{await copyFile(source,target,constants.COPYFILE_EXCL);},
    read:readOutput
});

/** Only publication reads .env, and the process environment wins (including
 * an explicitly empty value). Ignore all other .env settings. */
export async function localPublishToken(directory:string,environment:NodeJS.ProcessEnv=process.env):Promise<string>{
    if(environment.NPM_TOKEN!==undefined)return environment.NPM_TOKEN.trim();
    try{return (parseEnv(await readFile(join(directory,'.env'),'utf8')).NPM_TOKEN??'').trim();}
    catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return '';throw e;}
}
// Credential acquisition and JSON parsing can throw messages containing secrets.
// Only expose a safe OS error code at those boundaries.
const errorCode=(e:unknown):string=>typeof e==='object'&&e!==null&&'code' in e&&typeof e.code==='string'&&/^[A-Z][A-Z0-9_]*$/.test(e.code)?' ('+e.code+')':'';
const publishCommand='pnpm publish --ignore-scripts --no-git-checks';

/** Capture machine-readable output without logging credentials or treating a
 * failed Git invocation as a dirty working tree. */
async function capture(run:ShellRunner,request:Parameters<ShellRunner>[0]){
    const chunks:Buffer[]=[],stderr:Buffer[]=[];
    const result=await run(request,chunk=>{(chunk.channel==='stdout'?chunks:stderr).push(Buffer.from(chunk.content));});
    return {result,stdout:Buffer.concat(chunks).toString().trim(),stderr:Buffer.concat(stderr).toString().trim()};
}
const succeeded=(result:ErrorsOr<ExecutionResult>)=>'value' in result&&result.value.kind==='exited'&&result.value.code===0;

/** Keep registry interpretation at the npm adapter boundary. An exact
 * identity is positive evidence; only an explicit E404 is evidence of
 * non-visibility. A timeout, auth error or malformed result is unknown. */
type RegistryVisibility={kind:'published'}|{kind:'not-visible'}|{kind:'unknown';reason:string};
function registryVisibility(probe:Awaited<ReturnType<typeof capture>>,identity:string):RegistryVisibility{
    let response:unknown;
    try{response=JSON.parse(probe.stdout);}catch{return {kind:'unknown',reason:'Registry lookup returned invalid JSON'};}
    if(succeeded(probe.result))return response===identity?{kind:'published'}:{kind:'unknown',reason:'Unexpected registry identity'};
    const code=(response as {error?:{code?:unknown}}|null)?.error?.code;
    if('value' in probe.result&&probe.result.value.kind==='exited'&&probe.result.value.code!==0&&code==='E404')
        return {kind:'not-visible'};
    return {kind:'unknown',reason:'Registry lookup failed'+(typeof code==='string'&&/^[A-Z0-9_]+$/.test(code)?' ('+code+')':'')};
}

/** Verification uses the configured read-only view command, without requiring
 * a prepared dist manifest or publication credentials. Raw npm evidence
 * remains in the ordinary instance log. */
export const npmVerifyExecutor=(run:ShellRunner):Executor=>async(request,sink)=>{
    const match=/^npm view "((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?)" _id --json --prefer-online --registry=https?:\/\/[a-zA-Z0-9._:/-]+ --fetch-retries=0 --fetch-timeout=10000$/.exec(request.command);
    if(!match)return errors('Invalid npm verification command');
    const identity=match[1]!;
    try{
        const probe=await capture(run,request);
        if(probe.stdout)await sink({channel:'stdout',content:Buffer.from(probe.stdout+'\n')});
        if(probe.stderr)await sink({channel:'stderr',content:Buffer.from(probe.stderr+'\n')});
        const visibility=registryVisibility(probe,identity);
        if(visibility.kind==='published')return value({kind:'completed'});
        if(visibility.kind==='not-visible')return {errors:['Not visible (E404): '+identity],reference:'npm:E404'};
        return errors(visibility.reason+': '+identity);
    }catch(e){return makeErrorFromException('Registry status unknown for '+identity,e);}
};

export const publicationGitCheck=(run:ShellRunner):Executor=>async(request,sink)=>{
    const git=async(command:string)=>{
        const probe=await capture(run,{...request,command});
        if(!succeeded(probe.result))throw Error(command+' failed: '+('errors' in probe.result?probe.result.errors.join('; '):probe.stderr));
        return probe.stdout;
    };
    try{
        const preflight=request.command==='preflight-git';
        // An early check must not accidentally use an enclosing repository.
        const branch=await git(preflight?'git --git-dir=.git --work-tree=. symbolic-ref --short HEAD':'git symbolic-ref --short HEAD');
        if(branch!=='master'&&branch!=='main')return errors('Publication requires master or main, found '+branch);
        if(preflight){
            // Preparation may legitimately change files; commitRelease owns staging and pushing.
            if(await git('git ls-files --unmerged'))return errors('Resolve Git merge conflicts before publication');
            await git('git var GIT_COMMITTER_IDENT');
            await git('git push --dry-run --no-verify origin HEAD');
            await sink({channel:'stdout',content:Buffer.from('Publication Git preflight passed\n')});
            return value({kind:'completed'});
        }
        if(await git('git --no-optional-locks status --porcelain'))return errors('Publication requires a clean working tree');
        const head=await git('git rev-parse HEAD');
        const remote=await git('git ls-remote --exit-code origin refs/heads/'+branch);
        if(remote.split(/\s+/)[0]!==head)return errors('Publication branch differs from origin/'+branch);
        await sink({channel:'stdout',content:Buffer.from('Publication Git checks passed\n')});
        return value({kind:'completed'});
    }catch(e){return makeErrorFromException('Publication Git validation',e);}
};

/** Registry identity comes from the prepared manifest, not the development
 * manifest (whose version is deliberately 0.0.0). */
async function publishMissing(run:ShellRunner,request:Parameters<ShellRunner>[0],sink:OutputSink):Promise<ErrorsOr<ExecutionResult>>{
    const path=join(request.directory,'dist','package.json');
    let source:string;
    try{source=await readFile(path,'utf8');}
    catch(e){return errors('Cannot read prepared npm manifest '+path+errorCode(e)+'. Check that preparation completed and the artifact is readable.');}
    let manifest:unknown;
    try{manifest=JSON.parse(source);}
    catch{return errors('Invalid JSON in prepared npm manifest '+path+'. Inspect the prepared artifact.');}
    if(typeof manifest!=='object'||manifest===null||Array.isArray(manifest))return errors('Expected an object in prepared npm manifest '+path);
    const {name,version,private:privatePackage,publishConfig}=manifest as Record<string,unknown>;
    if(typeof name!=='string'||! /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name))
        return errors('Invalid package name in prepared npm manifest '+path);
    if(typeof version!=='string'||! /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/.test(version))
        return errors('Invalid package version in prepared npm manifest '+path);
    const identity=name+'@'+version;
    if(privatePackage===true)return errors('Cannot publish private package '+identity);
    if(typeof publishConfig!=='object'||publishConfig===null||!('registry' in publishConfig)||publishConfig.registry!=='https://registry.npmjs.org/')
        return errors('Invalid publication registry for '+identity+' in '+path+'; expected https://registry.npmjs.org/');
    let probe:Awaited<ReturnType<typeof capture>>;
    try{probe=await capture(run,{...request,command:'npm view "'+identity+'" _id --json --prefer-online --registry=https://registry.npmjs.org/ --fetch-retries=0 --fetch-timeout=10000'});}
    catch(e){return makeErrorFromException('Check registry visibility for '+identity,e);}
    if('errors' in probe.result)return errors('Cannot check registry visibility for '+identity+': '+probe.result.errors.join('; '));
    const visibility=registryVisibility(probe,identity);
    if(visibility.kind==='published'){
        await sink({channel:'stdout',content:Buffer.from('Already published: '+identity+'\n')});
        return value({kind:'completed'});
    }
    // Only explicit E404 permits upload, and the upload itself must succeed.
    if(visibility.kind==='unknown')return errors(visibility.reason+' for '+identity+': '+probe.stdout+' '+probe.stderr);
    try{
        const result=await run(request,sink);
        return 'errors' in result?{...result,errors:result.errors.map(message=>'Upload '+identity+': '+message)}:result;
    }catch(e){return makeErrorFromException('Upload '+identity,e);}
}
export const npmPublishExecutor=(run:ShellRunner,tokenFor:(directory:string)=>Promise<string>):Executor=>async(request,sink)=>{
    if(request.command==='validate-git'||request.command==='preflight-git')return publicationGitCheck(run)(request,sink);
    if(request.command!=='pnpm publish --ignore-scripts'&&request.command!==publishCommand)return errors('npm-publish expects a publication command');
    let token:string;
    try{token=await tokenFor(request.directory);}
    catch(e){return errors('Cannot read publication credentials for '+request.directory+errorCode(e)+'. Check NPM_TOKEN and the project .env file.');}
    let temp:string|undefined,stage='Prepare temporary npm authentication';
    const clean=(message:string)=>token?message.split(token).join('[REDACTED]'):message;
    try{
        if(!token){stage='Publish prepared npm package';return await publishMissing(run,request,sink);}
        temp=await mkdtemp(join(tmpdir(),'laoban-npm-auth-'));
        const config=join(temp,'auth.ini');
        // Never write the token value to disk. pnpm 11 expands this only
        // because the child receives the trusted auth file location.
        await writeFile(config,'//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n',{mode:0o600});
        const env={...request.env,NPM_TOKEN:token,PNPM_CONFIG_NPMRC_AUTH_FILE:config,NPM_CONFIG_USERCONFIG:config};
        // Avoid leaking a token even if a tool writes it split across chunks.
        const secret=Buffer.from(token),replacement=Buffer.from('[REDACTED]');
        const pending=new Map<OutputChunk['channel'],Buffer>();
        const redact:OutputSink=async chunk=>{
            let bytes=Buffer.concat([pending.get(chunk.channel)??Buffer.alloc(0),Buffer.from(chunk.content)]);
            const pieces:Buffer[]=[];
            for(let i=bytes.indexOf(secret);i>=0;i=bytes.indexOf(secret)){
                pieces.push(bytes.subarray(0,i),replacement);bytes=bytes.subarray(i+secret.length);
            }
            let keep=Math.min(bytes.length,secret.length-1);
            while(keep>0&&!bytes.subarray(bytes.length-keep).equals(secret.subarray(0,keep)))keep--;
            pieces.push(bytes.subarray(0,bytes.length-keep));pending.set(chunk.channel,bytes.subarray(bytes.length-keep));
            const content=Buffer.concat(pieces);if(content.length)await sink({channel:chunk.channel,content});
        };
        stage='Publish prepared npm package';
        const result=await publishMissing(run,{...request,env},redact);
        for(const [channel,content] of pending)if(content.length)await sink({channel,content});
        return {...result,...('errors' in result?{errors:result.errors.map(clean)}:{}),
            ...(result.warnings?{warnings:result.warnings.map(clean)}:{})};
    }catch(e){return errors(stage+' in '+request.directory+': '+clean(e instanceof Error?e.message:String(e)));}
    finally{if(temp)await rm(temp,{recursive:true,force:true});}
};
/** Conservative host-shell budgets, leaving headroom for shell wrapping.
 * Windows cmd.exe counts UTF-16 units; POSIX exec counts bytes. These are
 * planning budgets, not a guarantee against shell expansion or environment limits. */
export const nativeCommandCapacity=(platform:string):CommandCapacity=>(executor,request)=>
    executor!=='shell'?errors('Command capacity is not defined for executor: '+executor):
        value(platform==='win32'?request.command.length<=7000:Buffer.byteLength(request.command,'utf8')<=100000);
export const nativeExecutors=(files:FileAccess,inspectLocalTarget:InspectPath)=>valueOrThrow(createExecutorRegistry(files.paths,new Map<string,Executor>([
    ['shell',shellExecutor(files.paths,async path=>await inspectLocalTarget(path)==='directory',nativeShellRunner)],
    ['file',fileExecutor(files)],
    ['npm-prepare',npmPrepareExecutor(files.inspect)],
    ['npm-publish',npmPublishExecutor(nativeShellRunner,localPublishToken)],
    ['npm-verify',npmVerifyExecutor(nativeShellRunner)]
]),nativeCommandCapacity(process.platform)));

export {npmPrepareExecutor} from './publication';

/** Native execution and planning inputs, captured once for the CPU default. */
export const nativeExecutionDefaults={
    defaultWorkers:availableParallelism(),platform:()=>process.platform,sameScriptData:isDeepStrictEqual,workspaceSelectionDirectories:nativeWorkspaceSelectionDirectories
};
