import {errors,isErrors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ModuleImpact,ModulePredicate,OwnedModule} from '@laoban/module-discovery';
import {expandWorkspaceRequest,profileDurationKey} from '@laoban/script-runner';
import type {Candidate,CompositionOptions,Expansion,ScriptRequest} from '@laoban/script-runner';
import {failingModuleScripts,moduleProfileEstimates} from '@laoban/session';
import type {ProfileRecord,StatusRecord} from '@laoban/session';
import {debugMessage} from '@laoban/observability';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import type {ScriptCommandServices} from './index';
import type {InvocationRequest} from './invocation-request';
import type {ObserveScript,PreparedWorkspace} from './workspace-preparation';

type Expand=(predicate:ModulePredicate,impact:ModuleImpact,profileDurations?:ReadonlyMap<string,number>)=>ErrorsOr<Expansion>;
interface ScopedExpansion {
    readonly expanded:Expansion;
    readonly impact:ModuleImpact;
    readonly predicate:ModulePredicate;
}

function expander(services:ScriptCommandServices,request:ScriptRequest,args:readonly string[],invocation:InvocationRequest,prepared:PreparedWorkspace):Expand{
    return (predicate,knowledge,profileDurations)=>expandWorkspaceRequest(prepared.workspace,request,args,predicate,
        {paths:services.configFiles.paths,platform:services.platform(),...(services.executors.commandCapacity?{commandCapacity:services.executors.commandCapacity}:{}),
            sameScriptData:services.sameScriptData,intent:invocation.intent,runtime:prepared.runtimeVariables,
            workspaceSelectionDirectories:prepared.workspaceSelectionDirectories,impactedModules:new Set(knowledge.affected),
            changedModules:knowledge.changed===null?null:new Set(knowledge.changed),...(profileDurations?{profileDurations}:{})} satisfies CompositionOptions);
}

const selectedOwner=(selected:readonly OwnedModule[],key:{project:string;module:string})=>
    selected.some(m=>m.project.name===key.project&&m.module.name===key.module);

/** Retry scope is based on latest attributed leaf-script failures, not the root invocation name. */
export function failedScriptsForSelection(statuses:readonly StatusRecord[],selected:readonly OwnedModule[]):ReadonlyMap<string,ReadonlySet<string>>{
    const failed=new Map<string,Set<string>>();
    for(const key of failingModuleScripts(statuses)){
        if(!selectedOwner(selected,key))continue;
        const scripts=failed.get(key.module)??new Set<string>();
        scripts.add(key.script);
        failed.set(key.module,scripts);
    }
    return failed;
}

export function retryModules(probe:Expansion,failed:ReadonlyMap<string,ReadonlySet<string>>):ReadonlySet<string>{
    const retry=new Set<string>();
    for(const candidate of probe.candidates){
        if(candidate.action.kind!=='ready')continue;
        const leaf=candidate.path.at(-1)?.script??candidate.rootScript;
        for(const module of candidate.target.module===null?candidate.members:[candidate.target.module])
            if(failed.get(module)?.has(leaf))retry.add(module);
    }
    return retry;
}

async function failedExpansion(context:ExecutionContext,services:ScriptCommandServices,observed:ObserveScript,prepared:PreparedWorkspace,expand:Expand):Promise<ScopedExpansion>{
    const {selected,workspace,matches,impact}=prepared;
    const report=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    if(!selected.length)report(errors('No selected modules'));
    const statuses=report(await observed('scripts.read-status',()=>services.observationSource(services.configFiles.paths.join(workspace.root,'.laoban')).readStatus()));
    const failed=failedScriptsForSelection(statuses,selected);
    // Probe the current effective leaf scripts, including guards and templates.
    // No commands run. A standalone success may clear a failure from check.
    const retry=failed.size?retryModules(report(await observed('scripts.failure-scope',async()=>expand(
        (project,module)=>matches(project,module)&&failed.has(module.name),{...impact,affected:[...failed.keys()]}))),failed):new Set<string>();
    const finalImpact={...impact,affected:[...retry].sort()};
    debugMessage(context,'scripts',()=> 'Impact: latest failed status; '+retry.size+' failing modules selected');
    const predicate:ModulePredicate=(project,module)=>matches(project,module)&&retry.has(module.name);
    const expanded=retry.size?report(await observed('scripts.expand',async()=>expand(predicate,finalImpact))):{candidates:[],edges:[]};
    return {expanded,impact:finalImpact,predicate};
}

export function profileDurationsForSelection(history:readonly ProfileRecord[],selected:readonly OwnedModule[]):ReadonlyMap<string,number>{
    const durations=new Map<string,number>();
    for(const estimate of moduleProfileEstimates(history))
        if(selectedOwner(selected,estimate))durations.set(profileDurationKey(estimate.module,estimate.script,estimate.step),estimate.durationMs);
    return durations;
}

const isProfileCandidate=(c:Candidate)=>!!c.profilePartition&&c.action.kind==='ready';

async function acquireProfileDurations(context:ExecutionContext,services:ScriptCommandServices,observed:ObserveScript,prepared:PreparedWorkspace):Promise<ReadonlyMap<string,number>>{
    try{
        const history=await observed('scripts.read-profile',()=>services.observationSource(services.configFiles.paths.join(prepared.workspace.root,'.laoban')).readProfile());
        if(isErrors(history))debugMessage(context,'scripts',()=> 'Profile partition unavailable: '+history.errors.join('; '));
        else return profileDurationsForSelection(history.value,prepared.selected);
    }catch(e){debugMessage(context,'scripts',()=> 'Profile partition unavailable: '+String(e));}
    return new Map();
}

/** Historical durations are optional. Only a ready, opted-in plan requests them. */
async function profileGuidedExpansion(context:ExecutionContext,services:ScriptCommandServices,observed:ObserveScript,prepared:PreparedWorkspace,expand:Expand,scope:ScopedExpansion):Promise<Expansion>{
    if(!scope.expanded.candidates.some(isProfileCandidate))return scope.expanded;
    const durations=await acquireProfileDurations(context,services,observed,prepared);
    if(!durations.size)return scope.expanded;
    const expanded=reportOutcome(await observed('scripts.profile-partition',async()=>expand(scope.predicate,scope.impact,durations)),services.error);
    debugMessage(context,'scripts',()=> 'Profile-guided workspace commands: '+expanded.candidates.filter(isProfileCandidate).length);
    return expanded;
}

/** Older bundles may ignore args0. Never label a query for the configured version
 * as a historical lookup. Skipped candidates do not query the registry. */
export function validateVerificationExpansion(expanded:Expansion,requestedVersion:string|undefined):ErrorsOr<void>{
    const wrong=(c:Candidate)=>c.action.kind==='ready'&&
        (c.action.executor!=='npm-verify'||!c.action.command.startsWith('npm view "'+c.target.module+'@'+requestedVersion+'" _id '));
    return requestedVersion!==undefined&&expanded.candidates.some(wrong)
        ?errors('verifyPublish --version requires the updated npm-verify publication bundle (use args0 with the current version as its default). No registry queries were made.')
        :value(undefined);
}

export async function prepareScriptExpansion(context:ExecutionContext,services:ScriptCommandServices,observed:ObserveScript,request:ScriptRequest,args:readonly string[],invocation:InvocationRequest,prepared:PreparedWorkspace):Promise<Pick<ScopedExpansion,'expanded'|'impact'>>{
    const expand=expander(services,request,args,invocation,prepared);
    const {matches,impact}=prepared;
    const scope=invocation.intent.mode==='failing'?await failedExpansion(context,services,observed,prepared,expand):
        {predicate:matches,impact,expanded:reportOutcome(await observed('scripts.expand',async()=>expand(matches,impact)),services.error)};
    const expanded=await profileGuidedExpansion(context,services,observed,prepared,expand,scope);
    reportOutcome(validateVerificationExpansion(expanded,invocation.requestedVersion),services.error);
    debugMessage(context,'scripts',()=> 'Expanded '+expanded.candidates.length+' candidates');
    return {expanded,impact:scope.impact};
}
