import {isErrors,isValue,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {resolveProjectDirectory} from '@laoban/config-discovery';
import type {PathOperations} from '@laoban/config-discovery';
import {currentModuleDirectory,matchesOwnedModule,moduleDirectoryAbsolute,moduleImpact,ownedModules} from '@laoban/module-discovery';
import type {ChangeSet,LoadedWorkspace,ModuleImpact,ModulePredicate,ModuleSelection,OwnedModule} from '@laoban/module-discovery';
import {loadRuntimeConfig,selectWorkers} from '@laoban/runtime-config';
import type {RuntimeConfig} from '@laoban/runtime-config';
import {releaseVersion} from '@laoban/script-config';
import type {InvocationIntent} from '@laoban/script-runner';
import {debugMessage} from '@laoban/observability';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import {isPublicationScript} from './failure-report';
import type {FailureEvidence} from './failure-report';
import type {ScriptCommandServices} from './index';
import type {InvocationRequest,ScriptOptions} from './invocation-request';

export type ObserveScript=<T>(label:string,action:()=>Promise<ErrorsOr<T>>,success?:(r:ErrorsOr<T>)=>boolean)=>Promise<ErrorsOr<T>>;

export interface WorkspaceSelection {
    readonly members:readonly OwnedModule[];
    readonly selected:readonly OwnedModule[];
    readonly matches:ModulePredicate;
}

export function selectWorkspace(paths:PathOperations,start:string,workspace:LoadedWorkspace,selection:ModuleSelection,all:boolean|undefined):WorkspaceSelection{
    const current=all?undefined:currentModuleDirectory(paths,start,workspace);
    const members=workspace.projects.flatMap(p=>ownedModules(p.key,p.identity,p.modules));
    const matches:ModulePredicate=(identity,module)=>matchesOwnedModule(selection,identity,module)&&
        (!current||paths.relative(current,moduleDirectoryAbsolute(paths,identity,module))==='');
    return {members,matches,selected:members.filter(m=>matches(m.project,m.module))};
}

/** Fail open to full validation when attribution cannot be trusted. */
export function resolveWorkspaceImpact(paths:PathOperations,root:string,members:readonly OwnedModule[],snapshot:ChangeSet):ErrorsOr<ModuleImpact>{
    const result=moduleImpact(paths,root,members,snapshot);
    return isErrors(result)?moduleImpact(paths,root,members,{kind:'all',reason:result.errors.join('; ')}):result;
}

function impactMessage(impact:ModuleImpact):string{
    return impact.fullValidation
        ? 'Impact: Full validation ('+impact.reason+'); '+impact.affected.length+' workspace modules required'+
            (impact.changed===null?'':'; '+impact.changed.length+' directly changed')
        : 'Impact: '+impact.reason+'; '+(impact.changed?.length??0)+' directly changed, '+impact.affected.length+' affected';
}

async function acquireImpact(context:ExecutionContext,services:ScriptCommandServices,observed:ObserveScript,root:string,members:readonly OwnedModule[],intent:InvocationIntent):Promise<ModuleImpact>{
    if(intent.mode==='failing')return {changed:null,affected:[],reason:'latest failed status'};
    const snapshot=intent.mode==='build'?{kind:'all' as const,reason:'--build'}
        :reportOutcome(await observed('scripts.git-changes',async()=>value(await services.changes?.(root)??{kind:'all' as const,reason:'No change source'})),services.error);
    const impact=reportOutcome(resolveWorkspaceImpact(services.configFiles.paths,root,members,snapshot),services.error);
    debugMessage(context,'scripts',()=>impactMessage(impact));
    return impact;
}

function captureWorkspace(capture:FailureEvidence|undefined,workspace:LoadedWorkspace,options:ScriptOptions,verificationVersion:string|undefined):void{
    if(!capture)return;
    capture.root=workspace.root;
    capture.project=workspace.projects.map(p=>p.identity.name).join(', ');
    capture.selection=JSON.stringify(options);
    if(isPublicationScript(capture.script)&&verificationVersion!==undefined&&workspace.projects.every(p=>p.identity.version===verificationVersion)){
        const version=releaseVersion(verificationVersion);
        if(isValue(version))capture.releaseVersion=version.value;
    }
}

function runtimeVariables(runtime:RuntimeConfig,workers:number){
    return {localWorkers:workers,pnpmWorkspaceConcurrency:runtime.pnpmWorkspaceConcurrency??null,
        nodeTestConcurrency:runtime.nodeTestConcurrency??null,isolatedNodeTestConcurrency:runtime.isolatedNodeTestConcurrency??null};
}

async function acquireRuntime(context:ExecutionContext,services:ScriptCommandServices,observed:ObserveScript,root:string,options:ScriptOptions,override:number|undefined){
    const paths=services.configFiles.paths;
    const runtime=reportOutcome(await observed('scripts.runtime-config',()=>loadRuntimeConfig(services.configFiles,root,services.formats,services.defaultWorkers,options.runtimeConfig?paths.resolve(services.cwd(),options.runtimeConfig):undefined)),services.error);
    const {count:workers,source}=selectWorkers(runtime,override);
    const origin={cli:'--workers',config:'.laoban/config.yaml','cpu-default':'CPU default'}[source];
    debugMessage(context,'scripts',()=> 'Maximum local workers: '+workers+' ('+origin+')');
    debugMessage(context,'scripts',()=> 'pnpm workspace concurrency: '+(runtime.pnpmWorkspaceConcurrency??'native default'));
    debugMessage(context,'scripts',()=> 'Node test concurrency: '+(runtime.nodeTestConcurrency??'native default'));
    debugMessage(context,'scripts',()=> 'Profile-isolated Node test concurrency: '+(runtime.isolatedNodeTestConcurrency??runtime.nodeTestConcurrency??'native default'));
    return {runtime,workers,runtimeVariables:runtimeVariables(runtime,workers)};
}

/** The adapter may supply the native selection universe; absence or failure
 * leaves ordinary inclusion selection. Never infer package-manager syntax. */
async function acquireSelectionInventory(context:ExecutionContext,services:ScriptCommandServices,workspace:LoadedWorkspace,selected:readonly OwnedModule[]):Promise<ReadonlyMap<string,readonly string[]>>{
    const directories=new Map<string,readonly string[]>();
    if(selected.length<=1||!services.workspaceSelectionDirectories)return directories;
    for(const project of workspace.projects){
        try{
            const inventory=await services.workspaceSelectionDirectories(project.identity.directory);
            if(inventory!==undefined){
                directories.set(project.identity.directory,inventory);
                debugMessage(context,'scripts',()=> 'Native workspace selection inventory: '+inventory.length+' directories');
            }
        }catch{debugMessage(context,'scripts',()=> 'Native workspace inventory unavailable; using inclusion selection');}
    }
    return directories;
}

export interface PreparedWorkspace extends WorkspaceSelection {
    readonly start:string;
    readonly workspace:LoadedWorkspace;
    readonly verificationVersion:string|undefined;
    readonly impact:ModuleImpact;
    readonly runtime:RuntimeConfig;
    readonly workers:number;
    readonly runtimeVariables:ReturnType<typeof runtimeVariables>;
    readonly workspaceSelectionDirectories:ReadonlyMap<string,readonly string[]>;
}

/** Keep acquisition order and capture preflight evidence before later effects. */
export async function acquireWorkspacePreparation(context:ExecutionContext,services:ScriptCommandServices,observed:ObserveScript,invocation:InvocationRequest,options:ScriptOptions,capture?:FailureEvidence):Promise<PreparedWorkspace>{
    const start=reportOutcome(await resolveProjectDirectory(services.configFiles,options.directory??services.cwd()),services.error);
    const workspace=reportOutcome(await observed('scripts.load',()=>services.loadWorkspace(start)),services.error);
    const verificationVersion=invocation.requestedVersion??workspace.projects[0].identity.version;
    captureWorkspace(capture,workspace,options,verificationVersion);
    const selection=selectWorkspace(services.configFiles.paths,start,workspace,invocation.selection,options.all);
    const impact=await acquireImpact(context,services,observed,workspace.root,selection.members,invocation.intent);
    const runtime=await acquireRuntime(context,services,observed,workspace.root,options,invocation.override);
    const workspaceSelectionDirectories=await acquireSelectionInventory(context,services,workspace,selection.selected);
    return {start,workspace,verificationVersion,...selection,impact,...runtime,workspaceSelectionDirectories};
}
