import {errors,isErrors,isValue,value} from '@laoban/errors';
import {resolveProjectDirectory,findWorkspaceRoot} from '@laoban/config-discovery';
import {compileSelection,currentModuleDirectory,matchesOwnedModule,moduleDirectoryAbsolute,normalPath,moduleImpact,ownedModules} from '@laoban/module-discovery';
import type {ModuleImpact,ModulePredicate} from '@laoban/module-discovery';
import {candidateGraph,compareCandidates,expandWorkspaceRequest,normaliseExecutionPlan,runExecutionPlan,wireSingletonBarriers,resolveInvocationIntent,profileDurationKey,occurrence} from '@laoban/script-runner';
import {validationIdentity} from './validation-identity';
import type {Candidate,ScriptRequest,Expansion,CompositionOptions,CommandVisitor} from '@laoban/script-runner';
import {graphEdges} from '@laoban/graph';
import {reduceAcyclicGraph} from '@laoban/topological-sort';
import {parseWorkerOverride,loadRuntimeConfig,selectWorkers} from '@laoban/runtime-config';
import {dispatch} from '@laoban/execution';
import {createInstanceRecorder,runSession,observeExecution,sessionEnvironment,sessionInstanceId,failingModuleScripts,moduleProfileEstimates,defaultSessionRecording} from '@laoban/session';
import type {Session,StatusRecord,OperationProfile} from '@laoban/session';
import {debugMessage,withMetrics,withProfiling} from '@laoban/observability';
import type {ExecutionContext} from '@laoban/observability';
import type {SelectionOptions} from '@laoban/module-discovery';
import type {ListingPresentationOptions} from '@laoban/command-support';
import type {ScriptCommandServices,ScriptInvocationEvidence} from './index';
import {prepareReports,collectReports} from './script-results';
import type {ReportTarget} from './script-results';
import {reportOutcome,failureLogHints} from '@laoban/command-support';
import {formatGitSnapshot} from '@laoban/module-discovery';
import type {GitSnapshot} from '@laoban/module-discovery';
import {dryRunLines, commandText} from './dry-run';
import {isValidationScript,isPublicationScript,createFailureEvidence,renderFailureReport,exceptionDetails,renderValidationSummary,renderValidationObservations,renderValidationFailureDetails} from './failure-report';
import type {FailureEvidence} from './failure-report';
import {renderVerificationReport} from './verification-report';
import {runWithValidationProgress} from './validation-progress';
import {publicationLifecycle} from './publication-lifecycle';
import {checkPublicationRecovery,isRecoveryScript} from './publication-recovery';
import {inspectInterruptedPublication} from './interrupted-publication';
import {releaseVersion} from '@laoban/script-config';

export interface ScriptOptions extends SelectionOptions,ListingPresentationOptions {
    local?:boolean;worker?:boolean;runtimeConfig?:string;all?:boolean;dryRun?:boolean;full?:boolean;plan?:string;generationalPlan?:boolean;reduction?:boolean;showCommand?:boolean;verbose?:boolean;workers?:string;make?:boolean;build?:boolean;failing?:boolean;linksOrder?:string;version?:string;session?:string;recover?:boolean;
}
export async function invokeScript(context:ExecutionContext,services:ScriptCommandServices,request:ScriptRequest,args:readonly string[],options:ScriptOptions,onSession?:(id:string)=>void,failureContext?:ScriptInvocationEvidence):Promise<void>{
    if(options.recover){
        const report=<T>(result:import('@laoban/errors').ErrorsOr<T>)=>reportOutcome(result,services.error);
        if(!('name' in request)||request.name!=='publish'||!options.session||args.length||
            options.dryRun||options.plan!==undefined||options.generationalPlan||options.worker||options.json||options.full||options.failing)
            report(errors('Use laoban publish --recover --session <original-session-id> for read-only recovery inspection.'));
        const root=report(await findWorkspaceRoot(services.configFiles,options.directory??services.cwd()));
        context.output(report(await inspectInterruptedPublication(services.sessionData,root,options.session!,await validationSnapshot(services,root))));
        return;
    }
    const inherited=services.inheritedSession?.();
    if(inherited?.verbose&&!options.verbose){
        const root=await findWorkspaceRoot(services.configFiles,options.directory??services.cwd());
        if(isValue(root)){
            const canonical=await services.configFiles.canonicalPath(root.value);
            if(services.platform()==='win32'?inherited.root.toLowerCase()===canonical.toLowerCase():inherited.root===canonical)options={...options,verbose:true};
        }
    }
    const name='name' in request?request.name:undefined;
    const capture=(isValidationScript(name)||isPublicationScript(name))&&!options.dryRun&&options.plan===undefined&&!options.generationalPlan?createFailureEvidence(name):undefined;
    try{
        await invokeScriptInternal(context,services,request,args,options,onSession,capture);
    }catch(error){
        let reportWritten=false;
        if(capture){
            const hadExecutionSession=!!capture.session;
            if(!options.verbose&&isValidationScript(capture.script))context.output(renderValidationFailureDetails(capture));
            try{
                const paths=services.configFiles.paths;
                const root=capture.root??reportOutcome(await findWorkspaceRoot(services.configFiles,options.directory??services.cwd()),()=>{});
                capture.root=root;
                const store=services.sessionStores(paths.join(root,'.laoban','sessions')).sessions;
                if(!capture.session){
                    // A failed preflight still belongs to a normal diagnostic session.
                    const inherited=services.inheritedSession?.(),canonical=await services.configFiles.canonicalPath(root);
                    const parent=inherited&&(services.platform()==='win32'?inherited.root.toLowerCase()===canonical.toLowerCase():inherited.root===canonical)?inherited:undefined;
                    const failed=await runSession(store,defaultSessionRecording,{request,args,metadata:{command:capture.script}},undefined,async session=>{
                        capture.session=session;onSession?.(session.id);
                        return {commands:errors(...exceptionDetails(error)),evidence:[]};
                    },undefined,capture.script,parent?{parent}:{});
                    if(isErrors(failed)||!capture.session)throw Error('Unable to allocate failed '+capture.script+' session');
                }
                if(!store.writeFailureReport)throw Error('Session adapter does not support failure reports');
                const end=await validationSnapshot(services,root);
                const path=await store.writeFailureReport(capture.session.id,capture.session.invocationId,renderFailureReport(capture,error,end,failureContext?.delivery));
                failureContext?.onReport?.(path);
                const nestedPublication=!!capture.session.invocationId&&isPublicationScript(capture.session.rootCommand);
                if(!nestedPublication||isValidationScript(capture.script))context.output('Failure report: '+path+'\n');
                reportWritten=true;
                if(!options.verbose&&!nestedPublication){
                    context.output('Copy failure report: laoban log --failure --session '+capture.session.id+' --clip\n');
                    if(isPublicationScript(capture.script))context.output('Before retrying, inspect Git and registry state; see the failure report.\n');
                }
            }catch(problem){services.error('Could not write '+capture.script+' failure report: '+String(problem)+'\n');}
            if(!options.verbose&&capture.session&&capture.root&&(isPublicationScript(capture.script)?hadExecutionSession:reportWritten)&&
                !(capture.session.invocationId&&isPublicationScript(capture.session.rootCommand)))
                context.output('Full logs (from '+capture.root+'): laoban log --session '+capture.session.id+'\n');
        }
        // Preserve the detailed exception until report persistence succeeds.
        // The Markdown and session retain diagnosis; avoid printing every failed instance.
        if(reportWritten&&!options.verbose&&capture?.summary)reportOutcome(errors(capture.summary),services.error);
        throw error;
    }
}
async function validationSnapshot(services:ScriptCommandServices,root:string):Promise<GitSnapshot>{
    try{return await services.gitSnapshot?.(root)??{kind:'unavailable',reason:'No Git snapshot source'};}
    catch{return {kind:'unavailable',reason:'Git snapshot unavailable'};}
}
async function invokeScriptInternal(context:ExecutionContext,services:ScriptCommandServices,request:ScriptRequest,args:readonly string[],options:ScriptOptions,onSession?:(id:string)=>void,capture?:FailureEvidence):Promise<void>{
    const paths=services.configFiles.paths;
    const report=<T>(result:import('@laoban/errors').ErrorsOr<T>)=>reportOutcome(result,services.error);
    if(options.plan!==undefined&&!['expanded','normalised','normalized'].includes(options.plan))report(errors('Expected --plan expanded or normalised'));
    if([options.dryRun,options.plan!==undefined,options.generationalPlan].filter(Boolean).length>1)report(errors('Choose one planning mode'));
    const recoveryScript='name' in request&&isRecoveryScript(request.name)?request.name:undefined;
    if(options.session!==undefined&&!recoveryScript)report(errors('--session is only for publishPackages or tagRelease recovery'));
    const verification='name' in request&&request.name==='verifyPublish';
    const compactValidation=!!capture&&isValidationScript(capture.script)&&!options.verbose;
    const requestedVersion=verification&&args[0]!==undefined?report(releaseVersion(args[0])):undefined;
    if(options.full&&!options.dryRun&&!verification)report(errors('--full requires --dry-run'));
    if(options.json&&!options.plan&&!options.generationalPlan&&!options.dryRun&&!verification)report(errors('--json requires a planning mode'));
    const intent=report(resolveInvocationIntent(options));
    if(intent.mode==='failing'&&!('name' in request))report(errors('--failing requires a named script'));
    const override=report(parseWorkerOverride(options.workers));
    const selection=report(compileSelection(options));
    const start=report(await resolveProjectDirectory(services.configFiles,options.directory??services.cwd()));
    const observed=<T>(label:string,action:()=>Promise<import('@laoban/errors').ErrorsOr<T>>,success:(r:import('@laoban/errors').ErrorsOr<T>)=>boolean=isValue)=>
        withProfiling(context.clock,context.profiling('scripts'),label,withMetrics(context.metrics('scripts'),label,success,action))();
    const workspace=report(await observed('scripts.load',()=>services.loadWorkspace(start)));
    const verificationVersion=requestedVersion??workspace.projects[0].identity.version;
    if(capture){
        capture.root=workspace.root;capture.project=workspace.projects.map(p=>p.identity.name).join(', ');capture.selection=JSON.stringify(options);
        if(isPublicationScript(capture.script)&&verificationVersion!==undefined&&workspace.projects.every(p=>p.identity.version===verificationVersion)){
            const version=releaseVersion(verificationVersion);
            if(isValue(version))capture.releaseVersion=version.value;
        }
    }
    const current=options.all?undefined:currentModuleDirectory(paths,start,workspace);
    const members=workspace.projects.flatMap(p=>ownedModules(p.key,p.identity,p.modules));
    const matches:ModulePredicate=(identity,module)=>matchesOwnedModule(selection,identity,module)&&
        (!current||paths.relative(current,moduleDirectoryAbsolute(paths,identity,module))==='');
    const selected=members.filter(m=>matches(m.project,m.module));
    let impact:ModuleImpact;
    if(intent.mode==='failing'){
        impact={changed:null,affected:[],reason:'latest failed status'};
    }else{
        const snapshot=intent.mode==='build'?{kind:'all' as const,reason:'--build'}
            :report(await observed('scripts.git-changes',async()=>value(await services.changes?.(workspace.root)??{kind:'all' as const,reason:'No change source'})));
        const impactResult=moduleImpact(paths,workspace.root,members,snapshot);
        // Ordinary scripts should not become unusable because unrelated module
        // links are invalid. Fail open to full validation, not to an empty plan.
        impact=report(isErrors(impactResult)?moduleImpact(paths,workspace.root,members,{kind:'all',reason:impactResult.errors.join('; ')}):impactResult);
        debugMessage(context,'scripts',()=>impact.fullValidation
            ? 'Impact: Full validation ('+impact.reason+'); '+impact.affected.length+' workspace modules required'+
                (impact.changed===null?'':'; '+impact.changed.length+' directly changed')
            : 'Impact: '+impact.reason+'; '+(impact.changed?.length??0)+' directly changed, '+impact.affected.length+' affected');
    }
    const runtime=report(await observed('scripts.runtime-config',()=>loadRuntimeConfig(services.configFiles,workspace.root,services.formats,services.defaultWorkers,options.runtimeConfig?paths.resolve(services.cwd(),options.runtimeConfig):undefined)));
    const {count:workers,source}=selectWorkers(runtime,override);
    const origin={cli:'--workers',config:'.laoban/config.yaml','cpu-default':'CPU default'}[source];
    debugMessage(context,'scripts',()=> 'Maximum local workers: '+workers+' ('+origin+')');
    const runtimeVariables={localWorkers:workers,pnpmWorkspaceConcurrency:runtime.pnpmWorkspaceConcurrency??null,
        nodeTestConcurrency:runtime.nodeTestConcurrency??null,isolatedNodeTestConcurrency:runtime.isolatedNodeTestConcurrency??null};
    debugMessage(context,'scripts',()=> 'pnpm workspace concurrency: '+(runtime.pnpmWorkspaceConcurrency??'native default'));
    debugMessage(context,'scripts',()=> 'Node test concurrency: '+(runtime.nodeTestConcurrency??'native default'));
    debugMessage(context,'scripts',()=> 'Profile-isolated Node test concurrency: '+(runtime.isolatedNodeTestConcurrency??runtime.nodeTestConcurrency??'native default'));
    // The native adapter may report the complete command selection universe.
    // No package-manager syntax, probing or guessing in the planner.
    const workspaceSelectionDirectories=new Map<string,readonly string[]>();
    if(selected.length>1&&services.workspaceSelectionDirectories)for(const project of workspace.projects){
        try{
            const directories=await services.workspaceSelectionDirectories(project.identity.directory);
            if(directories!==undefined){
                workspaceSelectionDirectories.set(project.identity.directory,directories);
                debugMessage(context,'scripts',()=> 'Native workspace selection inventory: '+directories.length+' directories');
            }
        }catch{debugMessage(context,'scripts',()=> 'Native workspace inventory unavailable; using inclusion selection');}
    }
    const expand=(predicate:ModulePredicate,knowledge:ModuleImpact,profileDurations?:ReadonlyMap<string,number>)=>expandWorkspaceRequest(workspace,request,args,predicate,
        {paths,platform:services.platform(),...(services.executors.commandCapacity?{commandCapacity:services.executors.commandCapacity}:{}),sameScriptData:services.sameScriptData,intent,runtime:runtimeVariables,workspaceSelectionDirectories,impactedModules:new Set(knowledge.affected),
            changedModules:knowledge.changed===null?null:new Set(knowledge.changed),...(profileDurations?{profileDurations}:{})} satisfies CompositionOptions);
    let expanded:Expansion;
    let finalPredicate=matches;
    if(intent.mode==='failing'){
        if(!selected.length)report(errors('No selected modules'));
        const statuses=report(await observed('scripts.read-status',()=>services.observationSource(paths.join(workspace.root,'.laoban')).readStatus()));
        const failed=new Map<string,Set<string>>();
        for(const key of failingModuleScripts(statuses)){
            if(!selected.some(m=>m.project.name===key.project&&m.module.name===key.module))continue;
            const scripts=failed.get(key.module)??new Set<string>();scripts.add(key.script);failed.set(key.module,scripts);
        }
        const retry=new Set<string>();
        if(failed.size){
            // Discover the current effective leaf scripts, including guarded and
            // templated references, using the same planner. No commands are run.
            // A standalone test success must clear a failure recorded by check.
            const probe=report(await observed('scripts.failure-scope',async()=>expand(
                (project,module)=>matches(project,module)&&failed.has(module.name),
                {...impact,affected:[...failed.keys()]})));
            for(const candidate of probe.candidates){
                if(candidate.action.kind!=='ready')continue;
                const leaf=candidate.path.at(-1)?.script??candidate.rootScript;
                for(const module of candidate.target.module===null?candidate.members:[candidate.target.module])
                    if(failed.get(module)?.has(leaf))retry.add(module);
            }
        }
        impact={...impact,affected:[...retry].sort()};
        debugMessage(context,'scripts',()=> 'Impact: latest failed status; '+retry.size+' failing modules selected');
        finalPredicate=(project,module)=>matches(project,module)&&retry.has(module.name);
        expanded=retry.size?report(await observed('scripts.expand',async()=>expand(finalPredicate,impact)))
            :{candidates:[],edges:[]};
    }else expanded=report(await observed('scripts.expand',async()=>expand(matches,impact)));
    // Profile history is optional planning knowledge, never a requirement for
    // execution. Read only when the effective, ready plan opts in.
    if(expanded.candidates.some(c=>c.profilePartition&&c.action.kind==='ready')){
        const durations=new Map<string,number>();
        try{
            const history=await observed('scripts.read-profile',()=>services.observationSource(paths.join(workspace.root,'.laoban')).readProfile());
            if(isErrors(history))debugMessage(context,'scripts',()=> 'Profile partition unavailable: '+history.errors.join('; '));
            else for(const estimate of moduleProfileEstimates(history.value)){
                if(selected.some(m=>m.project.name===estimate.project&&m.module.name===estimate.module))
                    durations.set(profileDurationKey(estimate.module,estimate.script,estimate.step),estimate.durationMs);
            }
        }catch(e){debugMessage(context,'scripts',()=> 'Profile partition unavailable: '+String(e));}
        if(durations.size){
            expanded=report(await observed('scripts.profile-partition',async()=>expand(finalPredicate,impact,durations)));
            debugMessage(context,'scripts',()=> 'Profile-guided workspace commands: '+expanded.candidates.filter(c=>c.profilePartition&&c.action.kind==='ready').length);
        }
    }
    // Older user-owned verification bundles may ignore script arguments.
    // Never label a lookup for the current version as a historical lookup.
    if(requestedVersion!==undefined&&expanded.candidates.some(c=>c.action.kind==='ready'&&
        (c.action.executor!=='npm-verify'||!c.action.command.startsWith('npm view "'+c.target.module+'@'+requestedVersion+'" _id '))))
        report(errors('verifyPublish --version requires the updated npm-verify publication bundle (use args0 with the current version as its default). No registry queries were made.'));
    debugMessage(context,'scripts',()=> 'Expanded '+expanded.candidates.length+' candidates');
    const displayDirectory=(path:string)=>{const rel=paths.relative(workspace.root,path);return normalPath(paths,paths.isAbsolute(rel)?path:rel||'.');};
    const show=(candidate:Candidate)=>candidate.action.kind==='ready'
        ? displayDirectory(candidate.action.directory)+'> '+commandText(candidate.action)
        : candidate.id+' [skipped: '+candidate.action.reason+']';
    if(options.plan==='expanded'){
        const original=report(candidateGraph(paths,wireSingletonBarriers(expanded)));
        const graph=options.reduction===false?original:report(reduceAcyclicGraph(original));
        const edges=graphEdges(graph).map(([from,to,reasons])=>({from,to,reasons:[...reasons]}));
        const nodes=[...graph.nodes.values()].sort(compareCandidates);
        context.output(options.json?JSON.stringify({options:intent,impact,nodes,edges})+'\n':
            nodes.map(n=>n.id+' '+show(n)).concat(edges.map(e=>e.from+' depends on '+e.to+' ('+e.reasons.join(', ')+')')).join('\n')+'\n');
        return;
    }
    const plan=report(await observed('scripts.normalise',async()=>normaliseExecutionPlan(paths,expanded,options.reduction!==false)));
    const batches=plan.generations.map(batch=>batch.map(id=>plan.graph.nodes.get(id)!).sort(compareCandidates));
    const baseLogPath=(n:Candidate)=>services.logPaths.instanceLogPath(n.id,n.target.module,members.find(m=>n.target.module===null?n.members.includes(m.module.name):m.module.name===n.target.module)?.project.name??workspace.projects[0].identity.name,
        {script:n.path.at(-1)?.script??n.rootScript,step:n.step,group:n.group});
    const planForSession=(session?:Session)=>({options:intent,impact,nodes:batches.flat().map(n=>({...n,logPath:session?services.logPaths.sessionLogPath(session,baseLogPath(n)):baseLogPath(n)})),edges:graphEdges(plan.graph).map(([from,to,reasons])=>({from,to,reasons:[...reasons]})),
        skipped:plan.skipped,singletons:[...plan.singletons].sort(),generations:batches.map(batch=>batch.map(n=>n.id))});
    const planDocument=planForSession();
    if(options.dryRun||options.plan||options.generationalPlan){
        if(options.json){
            context.output(JSON.stringify(planDocument)+'\n');
        }else if(options.plan){
            context.output(batches.flat().map(n=>n.id+' '+show(n)).concat(graphEdges(plan.graph).map(([from,to,reasons])=>from+' depends on '+to+' ('+[...reasons].join(', ')+')')).join('\n')+'\n');
        }else{
            for(const [i,batch] of batches.entries()){
                if(options.generationalPlan)context.output('Generation '+(i+1)+'\n');
                const lines=options.dryRun&&!options.full?dryRunLines(batch,show):batch.map(show);
                for(const line of lines)context.output(line+'\n');
            }
        }
        return;
    }
    if(!verification&&intent.mode==='failing'&&!expanded.candidates.length){context.output('No failing modules to retry\n');return;}
    // Before allocating the session or dispatching any command, regardless of
    // make/build/failing. Do not use the make baseline (which may be HEAD^).
    const snapshot=()=>validationSnapshot(services,workspace.root);
    const inherited=services.inheritedSession?.();
    const sameRoot=(a:string,b:string)=>services.platform()==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
    const canonicalRoot=await services.configFiles.canonicalPath(workspace.root);
    // A nested process targeting a different workspace (e.g. an integration
    // test fixture) is a separate user session, even if it inherited the env.
    const parent=inherited&&sameRoot(inherited.root,canonicalRoot)?inherited:undefined;
    const git=runtime.session.metadata||capture?await snapshot():undefined;
    if(capture&&git)capture.start=git;
    if(git)debugMessage(context,'scripts',()=>formatGitSnapshot(git));
    if(recoveryScript&&(!parent||parent.rootCommand!=='publish'||options.session!==undefined))
        report(await checkPublicationRecovery(services.sessionData,workspace.root,recoveryScript,options.session,git??await snapshot()));
    const root=paths.join(workspace.root,'.laoban','sessions');
    const store=services.sessionStores(root);
    const observationStore=services.observationStore(paths.join(workspace.root,'.laoban'));
    const statusObservations:StatusRecord[]=[];
    // The same successful writes also provide immutable invocation-local evidence.
    const history=capture?.script==='check'?{...observationStore,appendStatus:async(record:StatusRecord,owner?:string)=>{
        await observationStore.appendStatus(record,owner);statusObservations.push(record);
    }}:observationStore;
    const failedPackages=new Set<string>();
    const selectionMetadata={module:options.module,component:options.component,project:options.project,folder:options.folder,
        directory:options.directory,all:options.all,workers:options.workers,...(verification?{version:verificationVersion}: {}),...(options.session?{session:options.session}:{})};
    const wholeProject=options.all===true&&!options.module&&!options.component&&!options.project&&!options.folder&&intent.mode!=='failing'&&impact.fullValidation===true;
    // Publication must remain diagnosable if the process dies before result.json.
    // Reuse the ordinary session plan and instance journal, irrespective of
    // optional recording settings for everyday validation.
    const recording=capture&&isPublicationScript(capture.script)?{metadata:true,plan:true,events:true,result:true}:runtime.session;
    const recorded=report(await observed('scripts.run',()=>runSession(store.sessions,recording,
        {request,args,options:intent,workers,runtime:runtimeVariables,directory:start,metadata:{command:'name' in request?request.name:'run',selection:selectionMetadata,wholeProject,...(capture?.releaseVersion?{releaseVersion:capture.releaseVersion}:{}),...(git?{git}:{})}},planDocument,async session=>{
            if(capture)capture.session=session;
            if(capture&&isPublicationScript(capture.script)&&!parent&&!options.verbose)
                context.output('Release version: '+(capture.releaseVersion??'unavailable')+'\n');
            onSession?.(session.id);
            debugMessage(context,'scripts',()=> 'Session: '+session.id);
            const logPath=(n:Candidate)=>services.logPaths.sessionLogPath(session,baseLogPath(n));
            // Quiet validation scripts and registry verification still record and project all
            // evidence. Do not read the closed log back just to discard it.
            const compact=verification||compactValidation;
            const decoder=compact||services.scriptOutput?undefined:services.decodeOutput(context.output);
            const recorder=createInstanceRecorder(store.logs,compact?undefined:services.scriptOutput??decoder!.write);
            if(compactValidation&&isValidationScript(capture.script))context.output('Session: '+session.id+' — '+({check:'checking',compile:'compiling',test:'testing'}[capture.script])+' '+workspace.projects.map(p=>p.identity.name).join(', ')+' ('+plan.graph.nodes.size+' command(s))\n');
            const evidence=new Map<string,readonly string[]>();
            const visit:CommandVisitor=async(candidate,_signal,task)=>{
                if(compactValidation&&options.showCommand)context.output(show(candidate)+'\n');
                else if(verification&&options.showCommand)services.error(show(candidate)+'\n');
                const observations:string[]=[];
                let tail='';const tailDecoder=capture?new TextDecoder():undefined;
                let structured=false;
                const owner=members.find(m=>m.module.name===candidate.target.module);
                const project=owner?.project??members.find(m=>candidate.members.includes(m.module.name))?.project??workspace.projects[0].identity;
                const offset=paths.relative(workspace.root,candidate.action.directory);
                const outside=paths.isAbsolute(offset)||offset==='..'||offset.startsWith('..'+paths.sep);
                const digest=capture?.script==='check'?services.checkDefinitionDigest:undefined;
                const identity={...(capture?.script==='check'?{command:candidate.action.command}:{}),...(digest?{checkDefinition:validationIdentity(candidate,displayDirectory,digest)}:{}),session:session.id,instance:sessionInstanceId(session,candidate.id),invocation:session.invocationId?session.rootCommand??candidate.rootScript:candidate.rootScript,logPath:logPath(candidate),
                    ...(session.invocationId?{invocationId:session.invocationId}:{}),
                    script:candidate.path.at(-1)?.script??candidate.rootScript,step:candidate.step,directory:normalPath(paths,outside?candidate.action.directory:offset||'.'),
                    attribution:{project:project.name,module:owner?.module.name??null,component:owner?.module.component??null}};
                const reports:ReportTarget[]=(candidate.action.reports??[]).map(report=>{
                    const {definition,index,module,directory}=report;
                    const m=members.find(m=>m.module.name===module);
                    return {definition,directory,ownerDirectory:displayDirectory(m?moduleDirectoryAbsolute(paths,m.project,m.module):project.directory),archiveRoot:workspace.root,identity:{...identity,
                        ...(digest?{checkDefinition:validationIdentity(candidate,displayDirectory,digest,report)}:{}),
                        instance:JSON.stringify([identity.instance,'report',index,module]),
                        directory:displayDirectory(directory),attribution:{project:m?.project.name??project.name,module:m?.module.name??null,component:m?.module.component??null},
                        reportSource:{instance:identity.instance,project:identity.attribution.project,module:identity.attribution.module,file:definition.file,
                            ...(definition.archive?{archive:definition.archive}:{})}}};
                });
                const result=await recorder.run(session,{id:identity.instance,path:logPath(candidate),directory:candidate.action.directory,
                    exclusive:task.exclusive,quiet:!options.verbose&&candidate.action.quiet===true,...(options.showCommand&&!compact?{header:show(candidate)+'\n'}:{})},
                    async sink=>{
                        const prepared=await prepareReports(services.cleanup,reports);
                        if(isErrors(prepared))return prepared;
                        let operations:OperationProfile|undefined;
                        const gitProfile=context.profiling('git');
                        const execute=(env:Readonly<Record<string,string>>={})=>dispatch(services.executors,candidate.action.executor,
                            {...candidate.action,env:{...sessionEnvironment(session,canonicalRoot,identity.instance,options.verbose),...env}},capture?async chunk=>{
                                tail=(tail+tailDecoder!.decode(chunk.content,{stream:true})).slice(-2400);await sink(chunk);
                            }:sink);
                        const observed=await observeExecution(history,context.clock,candidate.action.status||!!candidate.action.results?.some(r=>'source' in r),
                            candidate.target.scope==='workspace'?{...identity,workspaceStep:occurrence(candidate)}:identity,
                            ()=>gitProfile.enabled&&services.profileGitProcesses?services.profileGitProcesses(execute,profile=>{
                                operations=profile;
                                for(const [name,samples] of Object.entries(profile.samples))for(const ns of samples)gitProfile.report(name,ns);
                                if(profile.incomplete)services.error('Git process profile incomplete ('+profile.incomplete+' trace issue(s))\n');
                            }):execute(),
                            displayDirectory(owner?moduleDirectoryAbsolute(paths,owner.project,owner.module):project.directory),()=>operations);
                        observations.push(...observed.evidence,...await collectReports(services.cleanup,history,context.clock,reports,observed.command,sink,status=>{
                            if(!status.succeeded&&status.attribution?.module)failedPackages.add(status.attribution.module);
                            if(capture){capture.status(status);if(!status.succeeded)structured ||= status.errors.length>0;}
                        },capture?message=>capture.incomplete(message):undefined));
                        return observed.command;
                    });
                if(capture&&(isErrors(result.command)||result.command.value.kind==='exited'&&result.command.value.code!==0)){
                    capture.command(candidate.id,identity.logPath,show(candidate),isErrors(result.command)?result.command.errors:['Exit code '+(result.command.value.kind==='exited'?result.command.value.code:'unknown')],structured?'':tail+tailDecoder!.decode(),identity.attribution.module,structured,identity.script,identity.directory);
                }
                evidence.set(candidate.id,[...result.evidence,...observations]);
                return result.command;
            };
            const publicationName='name' in request&&isPublicationScript(request.name)&&!options.verbose?request.name:undefined;
            if(publicationName&&!parent)context.output('Session: '+session.id+' — '+publicationName+' '+workspace.projects.map(p=>p.identity.name).join(', ')+' ('+plan.graph.nodes.size+' command(s))\n');
            // Explicit command details and inherited sessions may share the output stream.
            const commands=compactValidation?await runWithValidationProgress(plan,visit,workers,context.clock,context.output,!options.showCommand&&(!parent||services.exclusiveValidationOutput===true))
                :publicationName?await runWithValidationProgress(plan,visit,workers,context.clock,context.output,false,publicationName)
                :await runExecutionPlan(plan,visit,workers);
            decoder?.flush();
            return {commands,evidence:batches.flat().flatMap(c=>evidence.get(c.id)??[]),
                ...(capture?.script==='check'?{statusObservations}: {})};
        },undefined,'name' in request?request.name:'run',{...(parent?{parent}:{}),planForSession,completionMetadata:async()=>({git:await snapshot()})}),outcome=>isValue(outcome)&&outcome.value.succeeded));
    if(capture)capture.recording=[...recorded.evidence,...(isErrors(recorded.finalisation)?recorded.finalisation.errors:[])];
    const result=report(recorded.commands);
    const recordingErrors=[...recorded.evidence,...(isErrors(recorded.finalisation)?recorded.finalisation.errors:[])];
    if(verification){
        context.output(renderVerificationReport(result,plan,verificationVersion,recorded.session,recordingErrors,options));
        if(!result.succeeded||recordingErrors.length)
            report(errors('Publication verification incomplete. See laoban log --session '+recorded.session,...recordingErrors));
        return;
    }
    if(capture){
        capture.blocked=result.results.filter(r=>r.kind==='blocked').length;
        const first=result.results.find(r=>r.kind==='failed'),node=first?plan.graph.nodes.get(first.id):undefined;
        if(isValidationScript(capture.script))capture.summary=renderValidationSummary(result,capture,node?.path.at(-1)?.script??node?.rootScript);
        if(compactValidation)context.output(renderValidationObservations(capture));
    }
    const script='name' in request?request.name:undefined;
    const publication=script!==undefined&&isPublicationScript(script)&&!options.verbose;
    if(capture&&isPublicationScript(capture.script)){
        capture.lifecycle=publicationLifecycle(capture.script,capture.releaseVersion,plan,result,options.session??capture.session?.id);
        if(publication&&!parent){
            context.output(capture.lifecycle.summary+'\n');
            if(!result.succeeded&&capture.lifecycle.recovery.length)context.output(capture.lifecycle.recovery[0]+'\n');
            if(result.succeeded&&!recordingErrors.length&&capture.script==='publish'&&capture.releaseVersion)
                context.output('Registry visibility is separate: laoban verifyPublish --version '+capture.releaseVersion+'\n');
        }
    }
    if(publication&&(!result.succeeded||recordingErrors.length)){
        const problems=result.results.flatMap(r=>{
            if(r.kind!=='failed')return [];
            const node=plan.graph.nodes.get(r.id);
            const label=(node?.path.at(-1)?.script??script)+' (step '+(node?.step??'?')+')'+(node?.target.module?' — '+node.target.module:'');
            return isErrors(r.outcome)?r.outcome.errors.map(e=>label+': '+e):[label+': exit code '+(r.outcome.value.kind==='exited'?r.outcome.value.code:'unknown')];
        });
        const first=problems[0]??recordingErrors[0]??'Unknown failure';
        const nestedPublication=parent&&isPublicationScript(parent.rootCommand);
        const headline=script+(nestedPublication?' stopped at ':' FAILED: ')+first+(problems.length>1?' ('+problems.length+' failures; see logs)':'');
        report(errors(headline,...recordingErrors));
    }
    if(publication&&!parent)context.output(script+' PASSED\n');
    if(!result.succeeded){
        const problems=result.results.flatMap(r=>r.kind!=='failed'?[]:isErrors(r.outcome)
            ?r.outcome.errors.map(e=>r.id+': '+e):[r.id+': exit code '+(r.outcome.value.kind==='exited'?r.outcome.value.code:'unknown')]);
        const blocked=result.results.filter(r=>r.kind==='blocked').length;
        for(const r of result.results)if(r.kind==='failed'){
            const module=plan.graph.nodes.get(r.id)?.target.module;
            if(module)failedPackages.add(module);
        }
        report(errors(...problems,...(blocked?[blocked+' command(s) blocked by failed prerequisites']:[]),...recordingErrors,failureLogHints(recorded.session,failedPackages)));
    }
    if(recordingErrors.length)report(errors(...recordingErrors,failureLogHints(recorded.session,failedPackages,true)));
    if(compactValidation&&capture?.summary)context.output(capture.summary+'\n');
}
