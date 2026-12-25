import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,listingOptions} from '@laoban/command-support';
import type {GlobalOptions,ListingPresentationOptions} from '@laoban/command-support';
import type {Output} from '@laoban/observability';
import {invokeScript} from './script-command';
import type {ScriptOptions} from './script-command';
import type {ReportAccess} from './script-results';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {standardFileFormats} from '@laoban/config-discovery';
import {localFileAccess} from '@laoban/config-discovery/local';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import {loadLocalWorkspace,localGitChanges,localGitSnapshot} from '@laoban/module-discovery/local';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutorRegistry} from '@laoban/execution';
import {nativeExecutors,nativeFileAccess} from '@laoban/execution/local';
import {readLocalTextFile} from '@laoban/filesystem/local';
import type {ByteOutput,SessionStore,InstanceLogStore,ObservationStore,ObservationSource,InheritedSession} from '@laoban/session';
import {localSessionStore,localInstanceLogStore,localObservationStore} from '@laoban/session/local';
import {sessionEnvironmentVariable,inheritedSession} from '@laoban/session';

export interface ScriptCommandServices {
    readonly cwd:()=>string;
    readonly output:Output;
    readonly error:Output;
    readonly changes?:typeof localGitChanges;
    readonly gitSnapshot?:typeof localGitSnapshot;
    readonly cleanup:ReportAccess;
    readonly executors:ExecutorRegistry;
    readonly scriptOutput?:ByteOutput;
    readonly sessionStores:(root:string)=>{sessions:SessionStore;logs:InstanceLogStore};
    readonly observationStore:(root:string)=>ObservationStore;
    readonly observationSource:(root:string)=>ObservationSource;
    readonly platform:()=>string;
    readonly inheritedSession?:()=>InheritedSession|undefined;
    readonly configFiles:LocalFileAccess;
    readonly loadWorkspace:(directory:string)=>Promise<ErrorsOr<LoadedWorkspace>>;
}

export function registerScriptCommands<C>(cli:CliTypeclass<C>,root:C,services:ScriptCommandServices):void{
    const scriptOptions = [...listingOptions,
        {flags:'-a, --all',description:'Select across the workspace even from inside a module'},
        {flags:'--make',description:'Validate impacted modules (default; where configured)'},
        {flags:'--build',description:'Request full selected validation; retain native incremental state'},
        {flags:'--links-order <order>',description:'Override module step ordering (forward, reverse or none)'},
        {flags:'--failing',description:'Retry only modules with a latest failed status for this script or its composed scripts'},
        {flags:'-d, --dry-run',description:'Show resolved commands without executing (summarise repeated module commands)'},
        {flags:'--full',description:'Show every resolved command in a dry run'},
        {flags:'--dryRun',description:'Alias for --dry-run'},
        {flags:'--plan <stage>',description:'Inspect expanded or normalised execution graph'},
        {flags:'-g, --generational-plan',description:'Show prerequisite-first generations'},
        {flags:'--no-reduction',description:'Retain redundant dependency edges'},
        {flags:'-w, --workers <count>',description:'Maximum number of local workers (overrides .laoban/config.yaml)'},
        {flags:'-s, --show-command',description:'Print resolved command before executing'}
    ];
    for(const name of ['script','run','*'] as const)registerCommand(cli,root,{
        name,description:name==='run'?'Run an ad-hoc command':'Run a configured script',
        arguments:[{syntax:name==='run'?'<command>':'<script>'},{syntax:'[args...]',description:'Template arguments (args, args0, args1, ...)'}],
        options:scriptOptions,
        action:async([command,args]:[string,string[]],options:ScriptOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>
                invokeScript(context,services,name==='run'?{command}:{name:command},args??[],options))
    });
    cli.helpAfter(root,'\nConfigured scripts can also be invoked directly: laoban <script> [args...]');}

export const nativeScriptServices=(executors:ExecutorRegistry=nativeExecutors(),formats:StructuredFileFormats=standardFileFormats())=>({
    executors,configFiles:localFileAccess,cleanup:{...nativeFileAccess,readText:readLocalTextFile},
    changes:localGitChanges,gitSnapshot:localGitSnapshot,platform:()=>process.platform,
    currentSession:()=>process.env[sessionEnvironmentVariable],inheritedSession:()=>inheritedSession(process.env),
    sessionStores:(root:string)=>({sessions:localSessionStore(root),logs:localInstanceLogStore(root)}),
    observationStore:localObservationStore,observationSource:localObservationStore,
    loadWorkspace:(directory:string)=>loadLocalWorkspace(directory,executors.syntax,formats)
});
export * from './script-command';
export * from './script-results';
export * from './dry-run';
