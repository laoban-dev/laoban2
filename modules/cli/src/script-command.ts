import {join,relative,isAbsolute,sep} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {errors,isErrors,isValue} from '@laoban/errors';
import {resolveProjectDirectory} from '@laoban/config-discovery';
import {compileSelection,currentModuleDirectory,matchesOwnedModule,moduleDirectoryAbsolute,normalPath,moduleImpact,ownedModules} from '@laoban/module-discovery';
import {candidateGraph,compareCandidates,expandWorkspaceRequest,normaliseExecutionPlan,runExecutionPlan,wireSingletonBarriers,resolveInvocationIntent} from '@laoban/script-runner';
import type {Candidate,ScriptRequest} from '@laoban/script-runner';
import {graphEdges} from '@laoban/graph';
import {reduceAcyclicGraph} from '@laoban/topological-sort';
import {parseWorkerOverride,loadRuntimeConfig,selectWorkers} from '@laoban/runtime-config';
import {dispatch} from '@laoban/execution';
import {InstanceRecorder,runSession,instanceLogPath,observeExecution,sessionEnvironmentVariable} from '@laoban/session';
import {debugMessage,withMetrics,withProfiling} from '@laoban/observability';
import type {ExecutionContext} from '@laoban/observability';
import type {ListingOptions} from './module-listing';
import type {CommandServices} from './commands';
import {prepareReports,collectReports} from './script-results';
import type {ReportTarget} from './script-results';
import {reportOutcome} from './diagnostics';

export interface ScriptOptions extends ListingOptions {
    all?:boolean;dryRun?:boolean;plan?:string;generationalPlan?:boolean;reduction?:boolean;showCommand?:boolean;workers?:string;make?:boolean;build?:boolean;
}
export async function invokeScript(context:ExecutionContext,services:CommandServices,request:ScriptRequest,args:readonly string[],options:ScriptOptions):Promise<void>{
    const report=<T>(result:import('@laoban/errors').ErrorsOr<T>)=>reportOutcome(result,services.error);
    if(options.plan!==undefined&&!['expanded','normalised','normalized'].includes(options.plan))report(errors('Expected --plan expanded or normalised'));
    if([options.dryRun,options.plan!==undefined,options.generationalPlan].filter(Boolean).length>1)report(errors('Choose one planning mode'));
    if(options.json&&!options.plan&&!options.generationalPlan&&!options.dryRun)report(errors('--json requires a planning mode'));
    const intent=report(resolveInvocationIntent(options));
    const override=report(parseWorkerOverride(options.workers));
    const selection=report(compileSelection(options));
    const start=report(await resolveProjectDirectory(services.configFiles,options.directory??services.cwd()));
    const observed=<T>(label:string,action:()=>Promise<import('@laoban/errors').ErrorsOr<T>>,success:(r:import('@laoban/errors').ErrorsOr<T>)=>boolean=isValue)=>
        withProfiling(context.clock,context.profiling('scripts'),label,withMetrics(context.metrics('scripts'),label,success,action))();
    const workspace=report(await observed('scripts.load',()=>services.loadWorkspace(start)));
    const current=options.all?undefined:currentModuleDirectory(start,workspace);
    const members=workspace.projects.flatMap(p=>ownedModules(p.key,p.identity,p.modules));
    const snapshot=intent.mode==='build'?{kind:'all' as const,reason:'--build'}
        :report(await observed('scripts.git-changes',async()=>({value:await services.changes?.(workspace.root)??{kind:'all' as const,reason:'No change source'}})));

    const impactResult=moduleImpact(workspace.root,members,snapshot);
    // Ordinary scripts should not become unusable because unrelated module
    // links are invalid. Fail open to full validation, not to an empty plan.
    const impact=report(isErrors(impactResult)?moduleImpact(workspace.root,members,{kind:'all',reason:impactResult.errors.join('; ')}):impactResult);
    debugMessage(context,'scripts',()=>impact.fullValidation
        ? 'Impact: Full validation ('+impact.reason+'); '+impact.affected.length+' workspace modules required'+
            (impact.changed===null?'':'; '+impact.changed.length+' directly changed')
        : 'Impact: '+impact.reason+'; '+(impact.changed?.length??0)+' directly changed, '+impact.affected.length+' affected');

    const runtime=report(await observed('scripts.runtime-config',()=>loadRuntimeConfig(services.configFiles,workspace.root)));
    const {count:workers,source}=selectWorkers(runtime,override);
    const origin={cli:'--workers',config:'.laoban/config.yaml','cpu-default':'CPU default'}[source];
    debugMessage(context,'scripts',()=> 'Maximum local workers: '+workers+' ('+origin+')');
    const runtimeVariables={localWorkers:workers,pnpmWorkspaceConcurrency:runtime.pnpmWorkspaceConcurrency??null,
        nodeTestConcurrency:runtime.nodeTestConcurrency??null};
    debugMessage(context,'scripts',()=> 'pnpm workspace concurrency: '+(runtime.pnpmWorkspaceConcurrency??'native default'));
    debugMessage(context,'scripts',()=> 'Node test concurrency: '+(runtime.nodeTestConcurrency??'native default'));
    const expanded=report(await observed('scripts.expand',async()=>expandWorkspaceRequest(workspace,request,args,
        (identity,module)=>matchesOwnedModule(selection,identity,module)&&(!current||relative(current,moduleDirectoryAbsolute(identity,module))===''),
        {platform:services.platform(),intent,runtime:runtimeVariables,impactedModules:new Set(impact.affected),changedModules:impact.changed===null?null:new Set(impact.changed)})));
    debugMessage(context,'scripts',()=> 'Expanded '+expanded.candidates.length+' candidates');
    const displayDirectory=(path:string)=>{const rel=relative(workspace.root,path);return normalPath(isAbsolute(rel)?path:rel||'.');};
    const show=(candidate:Candidate)=>candidate.action.kind==='ready'
        ? displayDirectory(candidate.action.directory)+'> '+(candidate.action.executor==='shell'?'':candidate.action.executor+':')+candidate.action.command
        : candidate.id+' [skipped: '+candidate.action.reason+']';
    if(options.plan==='expanded'){
        const original=report(candidateGraph(wireSingletonBarriers(expanded)));
        const graph=options.reduction===false?original:report(reduceAcyclicGraph(original));
        const edges=graphEdges(graph).map(([from,to,reasons])=>({from,to,reasons:[...reasons]}));
        const nodes=[...graph.nodes.values()].sort(compareCandidates);
        context.output(options.json?JSON.stringify({options:intent,impact,nodes,edges})+'\n':
            nodes.map(n=>n.id+' '+show(n)).concat(edges.map(e=>e.from+' depends on '+e.to+' ('+e.reasons.join(', ')+')')).join('\n')+'\n');
        return;
    }
    const plan=report(await observed('scripts.normalise',async()=>normaliseExecutionPlan(expanded,options.reduction!==false)));
    const batches=plan.generations.map(batch=>batch.map(id=>plan.graph.nodes.get(id)!).sort(compareCandidates));
    const logPath=(n:Candidate)=>instanceLogPath(n.id,n.target.module,members.find(m=>n.target.module===null?n.members.includes(m.module.name):m.module.name===n.target.module)?.project.name??workspace.projects[0].identity.name,
        {script:n.path.at(-1)?.script??n.rootScript,step:n.step,group:n.group});
    const planDocument={options:intent,impact,nodes:batches.flat().map(n=>({...n,logPath:logPath(n)})),edges:graphEdges(plan.graph).map(([from,to,reasons])=>({from,to,reasons:[...reasons]})),
        skipped:plan.skipped,singletons:[...plan.singletons].sort(),generations:batches.map(batch=>batch.map(n=>n.id))};
    if(options.dryRun||options.plan||options.generationalPlan){
        if(options.json){
            context.output(JSON.stringify(planDocument)+'\n');
        }else if(options.plan){
            context.output(batches.flat().map(n=>n.id+' '+show(n)).concat(graphEdges(plan.graph).map(([from,to,reasons])=>from+' depends on '+to+' ('+[...reasons].join(', ')+')')).join('\n')+'\n');
        }else{
            for(const [i,batch] of batches.entries()){
                if(options.generationalPlan)context.output('Generation '+(i+1)+'\n');
                for(const n of batch)context.output(show(n)+'\n');
            }
        }
        return;
    }
    const root=join(workspace.root,'.laoban','sessions');
    const store=services.sessionStores(root);
    const history=services.observationStore(join(workspace.root,'.laoban'));
    const recorded=report(await observed('scripts.run',()=>runSession(store.sessions,runtime.session,
        {request,args,options:intent,workers,runtime:runtimeVariables,directory:start},planDocument,async session=>{
            debugMessage(context,'scripts',()=> 'Session: '+session.id);
            const decoder=new StringDecoder('utf8');
            const recorder=new InstanceRecorder(store.logs,services.scriptOutput??(bytes=>context.output(decoder.write(Buffer.from(bytes)))));
            const evidence=new Map<string,readonly string[]>();
            const commands=await runExecutionPlan(plan,async(candidate,_signal,task)=>{
                const observations:string[]=[];
                const owner=members.find(m=>m.module.name===candidate.target.module);
                const project=owner?.project??members.find(m=>candidate.members.includes(m.module.name))?.project??workspace.projects[0].identity;
                const offset=relative(workspace.root,candidate.action.directory);
                const outside=isAbsolute(offset)||offset==='..'||offset.startsWith('..'+sep);
                const identity={session:session.id,instance:candidate.id,invocation:candidate.rootScript,logPath:logPath(candidate),
                    script:candidate.path.at(-1)?.script??candidate.rootScript,step:candidate.step,directory:normalPath(outside?candidate.action.directory:offset||'.'),
                    attribution:{project:project.name,module:owner?.module.name??null,component:owner?.module.component??null}};
                const reports:ReportTarget[]=(candidate.action.reports??[]).map(({definition,index,module,directory})=>{
                    const m=members.find(m=>m.module.name===module);
                    return {definition,directory,ownerDirectory:displayDirectory(m?moduleDirectoryAbsolute(m.project,m.module):project.directory),archiveRoot:workspace.root,identity:{...identity,
                        instance:JSON.stringify([candidate.id,'report',index,module]),
                        directory:displayDirectory(directory),attribution:{project:m?.project.name??project.name,module:m?.module.name??null,component:m?.module.component??null},
                        reportSource:{instance:identity.instance,project:identity.attribution.project,module:identity.attribution.module,file:definition.file,
                            ...(definition.archive?{archive:definition.archive}:{})}}};
                });
                const result=await recorder.run(session,{id:candidate.id,path:logPath(candidate),directory:candidate.action.directory,
                    exclusive:task.exclusive,...(options.showCommand?{header:show(candidate)+'\n'}:{})},
                    async sink=>{
                        const prepared=await prepareReports(services.cleanup,reports);
                        if(isErrors(prepared))return prepared;
                        const observed=await observeExecution(history,context.clock,candidate.action.status||!!candidate.action.results?.some(r=>'source' in r),identity,
                            ()=>dispatch(services.executors,candidate.action.executor,{...candidate.action,env:{[sessionEnvironmentVariable]:session.id}},sink),
                            displayDirectory(owner?moduleDirectoryAbsolute(owner.project,owner.module):project.directory));
                        observations.push(...observed.evidence,...await collectReports(services.cleanup,history,context.clock,reports,observed.command,sink));
                        return observed.command;
                    });
                evidence.set(candidate.id,[...result.evidence,...observations]);
                return result.command;
            },workers);
            if(!services.scriptOutput)context.output(decoder.end());
            return {commands,evidence:batches.flat().flatMap(c=>evidence.get(c.id)??[])};
        },undefined,'name' in request?request.name:'run'),outcome=>isValue(outcome)&&outcome.value.succeeded));
    const result=report(recorded.commands);
    const recordingErrors=[...recorded.evidence,...(isErrors(recorded.finalisation)?recorded.finalisation.errors:[])];
    if(!result.succeeded){
        const problems=result.results.flatMap(r=>r.kind!=='failed'?[]:isErrors(r.outcome)
            ?r.outcome.errors.map(e=>r.id+': '+e):[r.id+': exit code '+(r.outcome.value.kind==='exited'?r.outcome.value.code:'unknown')]);
        const blocked=result.results.filter(r=>r.kind==='blocked').length;
        report(errors(...problems,...(blocked?[blocked+' command(s) blocked by failed prerequisites']:[]),...recordingErrors));
    }
    if(recordingErrors.length)report(errors(...recordingErrors));
}
