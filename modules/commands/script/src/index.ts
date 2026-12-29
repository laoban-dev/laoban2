import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,listingOptions,reportOutcome} from '@laoban/command-support';
import type {GlobalOptions,ListingPresentationOptions} from '@laoban/command-support';
import type {Output,ExecutionContext} from '@laoban/observability';
import type {ScriptRequest} from '@laoban/script-runner';
import {invokeScript} from './script-command';
import {releaseVersion} from '@laoban/script-config';
import type {ScriptOptions} from './script-command';
import type {ReportAccess} from './script-results';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import type {ChangeSet,GitSnapshot} from '@laoban/module-discovery';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutorRegistry} from '@laoban/execution';
import {filesystemSessionData} from '@laoban/session';
import type {SessionDataAccess,ByteOutput,SessionStore,InstanceLogStore,ObservationStore,ObservationSource,InheritedSession,SessionLogPaths,DecodedByteOutput,OperationProfile} from '@laoban/session';

export interface ScriptRuntimeServices {
    readonly platform:()=>string;
    readonly profileGitProcesses?:<T>(work:(env:Readonly<Record<string,string>>)=>Promise<T>,report:(profile:OperationProfile)=>void)=>Promise<T>;
    readonly defaultWorkers:number;
    readonly sameScriptData:(a:unknown,b:unknown)=>boolean;
    readonly workspaceSelectionDirectories?:(directory:string)=>Promise<readonly string[]|undefined>;
    readonly currentSession?:()=>string|undefined;
    readonly inheritedSession?:()=>InheritedSession|undefined;
    /** The caller owns this invocation's output; no concurrent parent output. */
    readonly exclusiveValidationOutput?:boolean;
    readonly checkDefinitionDigest?:(data:string)=>string;
    readonly logPaths:SessionLogPaths;
    readonly decodeOutput:(output:Output)=>DecodedByteOutput;
}
/** Whole invocation boundary, independent of the task-level executor registry. */
export interface ScriptInvocationEvidence {
    readonly delivery?:{filename:string;revision:string;subject:string;thread?:string;change?:string;attempt?:number;batch?:readonly {filename:string;revision:string}[]};
    readonly deliveryLabel?:string;
    readonly onWorkerDispatch?:()=>void;
    readonly onWorkerAssigned?:(worker:string)=>Promise<void>;
    readonly onWorkerRevision?:(sha:string)=>void;
    readonly onReport?:(path:string)=>void;
}
export type ScriptExecutor=(context:ExecutionContext,services:ScriptCommandServices,request:ScriptRequest,
    args:readonly string[],options:ScriptOptions,onSession?:(id:string)=>void,failureContext?:ScriptInvocationEvidence)=>Promise<void>;

export interface ScriptCommandServices extends ScriptRuntimeServices {
    readonly scriptExecutor:ScriptExecutor;
    readonly cwd:()=>string;
    readonly output:Output;
    readonly error:Output;
    readonly changes?:(directory:string)=>Promise<ChangeSet>;
    readonly gitSnapshot?:(directory:string)=>Promise<GitSnapshot>;
    readonly cleanup:ReportAccess;
    readonly executors:ExecutorRegistry;
    readonly scriptOutput?:ByteOutput;
    readonly sessionData:SessionDataAccess;
    readonly sessionStores:(root:string)=>{sessions:SessionStore;logs:InstanceLogStore};
    readonly observationStore:(root:string)=>ObservationStore;
    readonly observationSource:(root:string)=>ObservationSource;
    readonly configFiles:LocalFileAccess;
    readonly formats:StructuredFileFormats;
    readonly loadWorkspace:(directory:string)=>Promise<ErrorsOr<LoadedWorkspace>>;
}

export function registerScriptCommands<C>(cli:CliTypeclass<C>,root:C,services:ScriptCommandServices):void{
    const scriptOptions = [...listingOptions,
        {flags:'-a, --all',description:'Select across the workspace even from inside a module'},
        {flags:'--local',description:'Force local execution, overriding workers.dispatch'},
        {flags:'--worker',description:'Force a configured script on an environment worker, overriding workers.dispatch'},
        {flags:'--runtime-config <path>',description:'Explicit machine runtime configuration (with --local)'},
        {flags:'--make',description:'Validate impacted modules (default; where configured)'},
        {flags:'--build',description:'Request full selected validation; retain native incremental state'},
        {flags:'--session <id>',description:'Original release session for recovery'},
        {flags:'--recover',description:'Inspect an interrupted publication session without running release commands'},
        {flags:'--version <version>',description:'Supply an exact release version as the first script argument (does not change project version)'},
        {flags:'--links-order <order>',description:'Override module and partitionable workspace step ordering (forward, reverse or none)'},
        {flags:'--failing',description:'Retry only modules with a latest failed status for this script or its composed scripts'},
        {flags:'-d, --dry-run',description:'Show resolved commands without executing (summarise repeated module commands)'},
        {flags:'--full',description:'Show every resolved command in a dry run, or all verification results'},
        {flags:'--dryRun',description:'Alias for --dry-run'},
        {flags:'--plan <stage>',description:'Inspect expanded or normalised execution graph'},
        {flags:'-g, --generational-plan',description:'Show prerequisite-first generations'},
        {flags:'--no-reduction',description:'Retain redundant dependency edges'},
        {flags:'-w, --workers <count>',description:'Maximum number of local workers (overrides .laoban/config.yaml)'},
        {flags:'-s, --show-command',description:'Print resolved command before executing'},
        {flags:'--verbose',description:'Stream full command output, including normally quiet steps and nested validation'}
    ];
    for(const name of ['script','run','*'] as const)registerCommand(cli,root,{
        name,hidden:name!=='run',description:name==='run'?'Run an ad-hoc command':'Run a configured script',
        arguments:[{syntax:name==='run'?'<command>':'<script>'},{syntax:'[args...]',description:'Template arguments (args, args0, args1, ...)'}],
        options:scriptOptions,
        action:async([command,args]:[string,string[]],options:ScriptOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>{
                const actualArgs=args??[];
                const version=options.version===undefined?undefined:reportOutcome(releaseVersion(options.version),services.error);
                return services.scriptExecutor(context,services,name==='run'?{command}:{name:command},version===undefined?actualArgs:[version,...actualArgs],options);
            })
    });
    cli.helpAfter(root,'\nRun scripts with: laoban <script> [args...] (or laoban script <script> [args...])');}

export const nativeScriptServices=(configFiles:LocalFileAccess,loadWorkspace:ScriptCommandServices['loadWorkspace'],executors:ExecutorRegistry,cleanup:ReportAccess,sessionStores:ScriptCommandServices['sessionStores'],observationStore:(root:string)=>ObservationStore&ObservationSource,formats:StructuredFileFormats,changes:NonNullable<ScriptCommandServices['changes']>,gitSnapshot:NonNullable<ScriptCommandServices['gitSnapshot']>,runtime:ScriptRuntimeServices,scriptExecutor:ScriptExecutor=invokeScript)=>({
    scriptExecutor,executors,configFiles,cleanup,formats,
    changes,gitSnapshot,...runtime,
    sessionStores,sessionData:filesystemSessionData({...cleanup,readBytes:configFiles.readBytes}),
    observationStore,observationSource:observationStore,loadWorkspace
});
export * from './script-command';
export * from './script-results';
export * from './dry-run';

export {isPublicationScript} from './publication-lifecycle';
