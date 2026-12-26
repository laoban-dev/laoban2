import {findWorkspaceRoot,resolveProjectDirectory,decodeDocument,isDocumentObject} from '@laoban/config-discovery';
import {loadRuntimeConfig,parseWorkerOverride} from '@laoban/runtime-config';
import {compileSelection} from '@laoban/module-discovery';
import {reportOutcome} from '@laoban/command-support';
import {errors,value,isErrors} from '@laoban/errors';
import {runSession,defaultSessionRecording} from '@laoban/session';
import {dispatchJob} from '@laoban/worker';
import type {Jcl} from '@laoban/worker';
import {workerConsole,importWorkerEvidence} from '@laoban/node-worker';
import {gitProjectRoot,workerGitProjectConfig,planLocalWorkerBundle} from '@laoban/node-git';
import type {ScriptCommandServices,ScriptOptions,CheckFailureContext} from '@laoban/command-script';
import type {ExecutionContext} from '@laoban/observability';
import type {GitSnapshot} from '@laoban/module-discovery';
import type {WorkerCommandServices} from './worker-command';

function checkArguments(args:readonly string[],options:ScriptOptions):string[]{
    const result=['check'];
    for(const [key,flag] of [['module','module'],['component','component'],['project','project'],['folder','folder'],
        ['linksOrder','links-order'],['workers','workers']] as const){
        if(options[key]!==undefined)result.push('--'+flag+'='+options[key]);
    }
    for(const [key,flag] of [['all','all'],['build','build'],['make','make'],['showCommand','show-command'],['verbose','verbose']] as const)
        if(options[key])result.push('--'+flag);
    if(options.reduction===false)result.push('--no-reduction');
    if(args.length)result.push('--',...args);
    return result;
}
export function nativeCheckDispatcher(worker:WorkerCommandServices):NonNullable<ScriptCommandServices['dispatchCheck']>{
    return async(context:ExecutionContext,services:ScriptCommandServices,args:readonly string[],options:ScriptOptions,
        onSession?: (id:string)=>void,failure?:CheckFailureContext)=>{
        const paths=services.configFiles.paths,report=<T>(r:import('@laoban/errors').ErrorsOr<T>)=>reportOutcome(r,services.error);
        // If discovery or config fails, the normal path owns preflight diagnostics.
        const found=await resolveProjectDirectory(services.configFiles,options.directory??services.cwd());
        if(isErrors(found)){if(options.worker)report(found);return false;}
        const start=found.value,discovered=await findWorkspaceRoot(services.configFiles,start);
        if(isErrors(discovered)){if(options.worker)report(discovered);return false;}
        const workspace=discovered.value,loaded=await loadRuntimeConfig(services.configFiles,workspace,services.formats,services.defaultWorkers);
        if(isErrors(loaded)){if(options.worker)report(loaded);return false;}
        const runtime=loaded.value;
        const config=runtime.workers;
        if(!options.worker&&!config?.dispatch)return false;
        if(!config)throw Error('Configure workers.directory to use --worker');
        if(failure?.delivery)failure.onWorkerDispatch?.();
        const snapshot=await services.gitSnapshot?.(workspace);
        const sha=failure?.delivery?.revision??(snapshot?.kind==='repository'&&!snapshot.dirty?snapshot.commitSha:null);
        if(!sha){
            if(options.worker)throw Error('--worker requires a clean committed Git source');
            context.output('Uncommitted or unavailable Git source; running check locally.\n');return false;
        }
        // Validation is the same as the local entry point; never drop flags.
        report(parseWorkerOverride(options.workers));report(compileSelection(options));
        if(options.make&&options.build)throw Error('Choose --make or --build');
        const root=await gitProjectRoot(workspace);
        const relative=(directory:string)=>paths.relative(root,directory).split(paths.sep).join('/')||'.';
        const projectConfig=report(decodeDocument(paths,'.laoban/laoban.yaml',await workerGitProjectConfig(workspace,sha),services.formats));
        if(!isDocumentObject(projectConfig)||typeof projectConfig.name!=='string'||!projectConfig.name.trim())
            throw Error('Expected explicit project name in committed .laoban/laoban.yaml');
        const project=projectConfig.name;
        const store=await worker.workerStore(paths.resolve(workspace,config.directory));
        const canonical=await services.configFiles.canonicalPath(workspace);
        const inherited=services.inheritedSession?.();
        const parent=inherited&&(services.platform()==='win32'?inherited.root.toLowerCase()===canonical.toLowerCase():inherited.root===canonical)?inherited:undefined;
        const marker=paths.join(workspace,'.laoban'),sessions=services.sessionStores(paths.join(marker,'sessions')).sessions;
        let verified=false;
        let failureReason:unknown;
        const run=async(session:string,rootCommand:string)=>{
            onSession?.(session);
            const consoles=new Map<string,ReturnType<typeof workerConsole>>();
            const poll=async(job:Jcl)=>{
                let console=consoles.get(job.sessionId);
                if(!console){console=workerConsole(context.output);consoles.set(job.sessionId,console);}
                await console.poll(store.jobDirectory(job.sessionId));
            };
            const {job,result}=await dispatchJob(store,worker.workerClock,config,async(w)=>{
                const inventory=w.heartbeat.repositories;
                const plan=await planLocalWorkerBundle(workspace,sha,inventory&&Object.hasOwn(inventory,project)?inventory[project]:undefined);
                const job=await store.submitNew({workerId:w.registration.id,project,sha,args:checkArguments(args,options),sync:plan.mode,
                    check:{directory:relative(start),workspace:relative(workspace),session,rootCommand}},
                    plan.mode==='none'?undefined:plan.writeBundle);
                context.output('Offered check '+sha+' to '+w.registration.name+' ('+plan.mode+'; '+job.sessionId+')\n');
                return job;
            },poll,message=>context.output(message+'\n'));
            consoles.get(job.sessionId)?.flush();
            const reportPath=await importWorkerEvidence(store.jobDirectory(job.sessionId),marker,session);
            if(reportPath){failure?.onReport?.(reportPath);context.output('Failure report: '+reportPath+'\n');}
            verified=result.revision===sha;
            if(verified)failure?.onWorkerRevision?.(sha);
            if(result.status!=='succeeded'||!verified)throw Error(result.status==='failed'?result.reason:'Worker did not verify the requested SHA');
            context.output('Worker check passed: '+sha+' ('+job.sessionId+')\n');
        };
        if(parent){await run(parent.session,parent.rootCommand);return true;}
        const git:GitSnapshot=snapshot?.kind==='repository'?snapshot:{kind:'unavailable',reason:'Git snapshot unavailable'};
        const recorded=report(await runSession(sessions,defaultSessionRecording,
            {request:{name:'check'},args,options:{mode:options.build?'build':'make'},metadata:{command:'check',selection:options,git}},
            undefined,async session=>{
                try{await run(session.id,session.rootCommand??'check');return {commands:value({succeeded:true}),evidence:[]};}
                catch(e){failureReason=e;return {commands:errors(e instanceof Error?e.message:String(e)),evidence:[]};}
            },undefined,'check',{completionMetadata:async()=>({git:verified?git:{kind:'unavailable',reason:'No definitive worker result'}})}));
        report(recorded.finalisation);
        if(!recorded.succeeded)throw failureReason??Error('Worker check failed');
        return true;
    };
}
