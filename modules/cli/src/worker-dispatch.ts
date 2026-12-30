import {poolCommunicationDefault} from './worker-pool';
import {findWorkspaceRoot,resolveProjectDirectory,decodeDocument,isDocumentObject} from '@laoban/config-discovery';
import {loadRuntimeConfig,parseWorkerOverride} from '@laoban/runtime-config';
import {compileSelection} from '@laoban/module-discovery';
import {reportOutcome} from '@laoban/command-support';
import {errors,value,isErrors} from '@laoban/errors';
import {runSession,defaultSessionRecording} from '@laoban/session';
import {dispatchJob} from '@laoban/worker';
import type {Jcl} from '@laoban/worker';
import {workerConsole,importWorkerEvidence} from '@laoban/node-worker';
import {gitProjectRoot} from '@laoban/node-git';
import type {ScriptExecutor,ScriptOptions} from '@laoban/command-script';
import {isPublicationScript} from '@laoban/command-script';
import type {GitSnapshot} from '@laoban/module-discovery';
import type {WorkerCommandServices} from './worker-command';

function scriptArguments(name:string,args:readonly string[],options:ScriptOptions):string[]{
    const result=[name];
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
/** Select the whole-script executor at the CLI composition boundary. The local
 * planner and scheduler know nothing about dispatch. */
export function nativeScriptExecutor(worker:WorkerCommandServices,local:ScriptExecutor):ScriptExecutor{
    return async(context,services,request,args,options,onSession,failure)=>{
        const executeLocal=()=>local(context,services,request,args,options,onSession,failure);
        if(options.recover)return executeLocal();
        if(options.local&&options.worker)throw Error('Choose --local or --worker, not both');
        if(options.runtimeConfig&&!options.local)throw Error('--runtime-config requires --local');
        if('name' in request&&isPublicationScript(request.name)){
            if(options.worker)throw Error(request.name+' requires the local release checkout; --worker is not supported');
            return executeLocal();
        }
        const dispatchable='name' in request&&!options.dryRun&&options.plan===undefined&&
            !options.generationalPlan&&!options.failing&&!options.json&&!options.full&&!options.runtimeConfig;
        if(options.worker&&!dispatchable)throw Error('--worker requires an ordinary committed-source named script');
        if(options.local||!dispatchable)return executeLocal();
        const name=request.name;
        const paths=services.configFiles.paths,report=<T>(r:import('@laoban/errors').ErrorsOr<T>)=>reportOutcome(r,services.error);
        // If discovery or config fails, the normal path owns preflight diagnostics.
        const found=await resolveProjectDirectory(services.configFiles,options.directory??services.cwd());
        if(isErrors(found)){if(options.worker)report(found);return executeLocal();}
        const start=found.value,discovered=await findWorkspaceRoot(services.configFiles,start);
        if(isErrors(discovered)){if(options.worker)report(discovered);return executeLocal();}
        const workspace=discovered.value;
        // A child check must build artifacts in the same release checkout,
        // not a worker's separate checkout. Ignore unrelated inherited sessions.
        const parentSession=services.inheritedSession?.();
        if(parentSession&&isPublicationScript(parentSession.rootCommand)){
            const canonical=await services.configFiles.canonicalPath(workspace);
            if(services.platform()==='win32'?parentSession.root.toLowerCase()===canonical.toLowerCase():parentSession.root===canonical){
                if(options.worker)throw Error('Publication validation requires the local release checkout; --worker is not supported');
                return executeLocal();
            }
        }
        const loaded=await loadRuntimeConfig(services.configFiles,workspace,services.formats,services.defaultWorkers);
        if(isErrors(loaded)){if(options.worker)report(loaded);return executeLocal();}
        const runtime=loaded.value;
        const config=runtime.workers;
        if(!options.worker&&!config.dispatch)return executeLocal();

        const snapshot=await services.gitSnapshot?.(workspace);
        const sha=failure?.delivery?.revision??(snapshot?.kind==='repository'&&!snapshot.dirty?snapshot.commitSha:null);
        if(!sha){
            if(options.worker)throw Error('--worker requires a clean committed Git source');
            context.output('Uncommitted or unavailable Git source; running '+name+' locally.\n');return executeLocal();
        }
        if(failure?.delivery)failure.onWorkerDispatch?.();
        // Validation is the same as the local entry point; never drop flags.
        report(parseWorkerOverride(options.workers));report(compileSelection(options));
        if(options.make&&options.build)throw Error('Choose --make or --build');
        const root=await gitProjectRoot(workspace);
        const relative=(directory:string)=>paths.relative(root,directory).split(paths.sep).join('/')||'.';
        const projectConfig=report(decodeDocument(paths,'.laoban/laoban.yaml',await worker.workerGitProjectConfig(workspace,sha),services.formats));
        if(!isDocumentObject(projectConfig)||typeof projectConfig.name!=='string'||!projectConfig.name.trim())
            throw Error('Expected explicit project name in committed .laoban/laoban.yaml');
        const project=projectConfig.name;
        const store=await worker.workerStore(worker.workerCommunicationDirectory(workspace,await poolCommunicationDefault(config.directory,worker.discoverPool)));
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
                const plan=await worker.planLocalWorkerBundle(workspace,sha,inventory&&Object.hasOwn(inventory,project)?inventory[project]:undefined);
                const job=await store.submitNew({workerId:w.registration.id,workerName:w.registration.name,project,sha,args:scriptArguments(name,args,options),sync:plan.mode,
                    script:{name,directory:relative(start),workspace:relative(workspace),session,rootCommand,deliveryLabel:failure?.deliveryLabel}},
                    plan.mode==='none'?undefined:plan.writeBundle);
                await failure?.onWorkerAssigned?.(w.registration.name);
                context.output('Offered '+name+' '+sha+' to '+w.registration.name+' ('+plan.mode+'; '+job.sessionId+')\n');
                return job;
            },poll,message=>context.output((failure?.deliveryLabel??name)+' — '+message+'\n'));
            consoles.get(job.sessionId)?.flush();
            const reportPath=await importWorkerEvidence(store.jobDirectory(job.sessionId),marker,session);
            if(reportPath){failure?.onReport?.(reportPath);context.output('Failure report: '+reportPath+'\n');}
            verified=result.revision===sha;
            if(verified)failure?.onWorkerRevision?.(sha);
            if(result.status==='failed')throw Error(result.reason);
            if(!verified&&failure?.delivery)throw Error('Worker did not verify the requested SHA');
            const detail=verified?sha:'started at '+sha+'; source changed or revision evidence unavailable';
            context.output('Worker '+name+' passed: '+detail+' ('+job.sessionId+')\n');
        };
        if(parent){await run(parent.session,parent.rootCommand);return;}
        const git:GitSnapshot=snapshot?.kind==='repository'?snapshot:{kind:'unavailable',reason:'Git snapshot unavailable'};
        const recorded=report(await runSession(sessions,defaultSessionRecording,
            {request:{name},args,options:{mode:options.build?'build':'make'},metadata:{command:name,selection:options,git}},
            undefined,async session=>{
                try{await run(session.id,session.rootCommand??name);return {commands:value({succeeded:true}),evidence:[]};}
                catch(e){failureReason=e;return {commands:errors(e instanceof Error?e.message:String(e)),evidence:[]};}
            },undefined,name,{completionMetadata:async()=>({git:verified?git:{kind:'unavailable',reason:'No definitive worker result'}})}));
        report(recorded.finalisation);
        if(!recorded.succeeded)throw failureReason??Error('Worker '+name+' failed');
        return;
    };
}
