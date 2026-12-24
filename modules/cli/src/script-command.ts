import {relative,isAbsolute} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {errors,isErrors,isValue} from 'laoban-errors';
import {resolveProjectDirectory} from 'laoban-config-discovery';
import {compileSelection,currentModuleDirectory,matchesOwnedModule,moduleDirectoryAbsolute,normalPath} from 'laoban-module-discovery';
import {candidateGraph,compareCandidates,expandWorkspaceRequest,normaliseExecutionPlan,runExecutionPlan,wireSingletonBarriers} from 'laoban-script-runner';
import type {Candidate,ScriptRequest} from 'laoban-script-runner';
import {graphEdges} from 'laoban-graph';
import {reduceAcyclicGraph} from 'laoban-topological-sort';
import {parseWorkerOverride,loadRuntimeConfig,effectiveWorkers} from 'laoban-runtime-config';
import {dispatch} from 'laoban-execution';
import {debugMessage,withMetrics,withProfiling} from 'laoban-observability';
import type {ExecutionContext} from 'laoban-observability';
import type {ListingOptions} from './module-listing.js';
import type {CommandServices} from './commands.js';
import {reportOutcome} from './diagnostics.js';

export interface ScriptOptions extends ListingOptions {
    all?:boolean;dryRun?:boolean;plan?:string;generationalPlan?:boolean;reduction?:boolean;showCommand?:boolean;workers?:string;
}
export async function invokeScript(context:ExecutionContext,services:CommandServices,request:ScriptRequest,args:readonly string[],options:ScriptOptions):Promise<void>{
    const report=<T>(result:import('laoban-errors').ErrorsOr<T>)=>reportOutcome(result,services.error);
    if(options.plan!==undefined&&!['expanded','normalised','normalized'].includes(options.plan))report(errors('Expected --plan expanded or normalised'));
    if([options.dryRun,options.plan!==undefined,options.generationalPlan].filter(Boolean).length>1)report(errors('Choose one planning mode'));
    if(options.json&&!options.plan&&!options.generationalPlan&&!options.dryRun)report(errors('--json requires a planning mode'));
    const override=report(parseWorkerOverride(options.workers));
    const selection=report(compileSelection(options));
    const start=report(await resolveProjectDirectory(services.configFiles,options.directory??services.cwd()));
    const observed=<T>(label:string,action:()=>Promise<import('laoban-errors').ErrorsOr<T>>,success:(r:import('laoban-errors').ErrorsOr<T>)=>boolean=isValue)=>
        withProfiling(context.clock,context.profiling('scripts'),label,withMetrics(context.metrics('scripts'),label,success,action))();
    const workspace=report(await observed('scripts.load',()=>services.loadWorkspace(start)));
    const current=options.all?undefined:currentModuleDirectory(start,workspace);
    const expanded=report(await observed('scripts.expand',async()=>expandWorkspaceRequest(workspace,request,args,
        (identity,module)=>matchesOwnedModule(selection,identity,module)&&(!current||relative(current,moduleDirectoryAbsolute(identity,module))===''),
        {platform:services.platform()})));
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
        context.output(options.json?JSON.stringify({nodes,edges})+'\n':
            nodes.map(n=>n.id+' '+show(n)).concat(edges.map(e=>e.from+' depends on '+e.to+' ('+e.reasons.join(', ')+')')).join('\n')+'\n');
        return;
    }
    const plan=report(await observed('scripts.normalise',async()=>normaliseExecutionPlan(expanded,options.reduction!==false)));
    const batches=plan.generations.map(batch=>batch.map(id=>plan.graph.nodes.get(id)!).sort(compareCandidates));
    if(options.dryRun||options.plan||options.generationalPlan){
        if(options.json){
            context.output(JSON.stringify({nodes:batches.flat(),edges:graphEdges(plan.graph).map(([from,to,reasons])=>({from,to,reasons:[...reasons]})),
                skipped:plan.skipped,singletons:[...plan.singletons].sort(),generations:batches.map(batch=>batch.map(n=>n.id))})+'\n');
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
    const runtime=report(await observed('scripts.runtime-config',()=>loadRuntimeConfig(services.configFiles,workspace.root)));
    const workers=effectiveWorkers(runtime,override);
    debugMessage(context,'scripts',()=> 'Maximum local workers: '+workers);
    const result=report(await observed('scripts.run',()=>runExecutionPlan(plan,async candidate=>{
        if(options.showCommand)context.output(show(candidate)+'\n');
        const stdout=new StringDecoder('utf8'),stderr=new StringDecoder('utf8');
        try{return await dispatch(services.executors,candidate.action.executor,candidate.action,chunk=>{
            if(chunk.channel==='stdout')context.output(stdout.write(Buffer.from(chunk.content)));
            else services.error(stderr.write(Buffer.from(chunk.content)));
        });}finally{context.output(stdout.end());services.error(stderr.end());}
    },workers),outcome=>isValue(outcome)&&outcome.value.succeeded));
    if(!result.succeeded){
        const problems=result.results.flatMap(r=>r.kind!=='failed'?[]:isErrors(r.outcome)
            ?r.outcome.errors.map(e=>r.id+': '+e):[r.id+': exit code '+(r.outcome.value.kind==='exited'?r.outcome.value.code:'unknown')]);
        const blocked=result.results.filter(r=>r.kind==='blocked').length;
        report(errors(...problems,...(blocked?[blocked+' command(s) blocked by failed prerequisites']:[])));
    }
}
