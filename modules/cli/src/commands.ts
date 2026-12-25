import {localFileAccess} from '@laoban/config-discovery/local';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {inspectConfig} from './config-command';
import type {ConfigOptions} from './config-command';
import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import type {Output, ExecutionContext} from '@laoban/observability';
import {observationSystems, runWithObservability} from './observability';
import type {GlobalOptions} from './observability';
import {discoverLocalProject, loadLocalWorkspace, localGitChanges, localGitSnapshot} from '@laoban/module-discovery/local';
import {inspectModuleGraph} from './module-graph';
import type {ModuleGraphOptions} from './module-graph';
import {listModules} from './module-listing';
import type {ListingOptions, LoadProject} from './module-listing';
import {localUpdateAccess} from '@laoban/generation/local';
import type {UpdateAccess} from '@laoban/generation';
import {updateCommand} from './update-command';
import type {UpdateOptions} from './update-command';
import {inspectModuleKnowledge, inspectTemplates} from './module-knowledge';
import type {LoadWorkspace, VariablesOptions} from './module-knowledge';
import {nativeExecutors,nativeFileAccess} from '@laoban/execution/local';
import {readLocalTextFile} from '@laoban/filesystem/local';
import {cleanCommand,cleanEmptyCommand} from './cleanup-command';
import type {CleanupAccess,CleanOptions,CleanEmptyOptions} from './cleanup-command';
import type {ExecutorRegistry} from '@laoban/execution';
import type {ByteOutput,SessionStore,InstanceLogStore,ObservationStore,ObservationSource} from '@laoban/session';
import {localSessionStore,localInstanceLogStore,localObservationStore} from '@laoban/session/local';
import {sessionEnvironmentVariable,inheritedSession} from '@laoban/session';
import {inspectHistory} from './history-command';
import {inspectSessionHistory} from './session-history-command';
import type {SessionHistoryOptions} from './session-history-command';
import type {HistoryOptions} from './history-command';
import {invokeScript} from './script-command';
import type {ScriptOptions} from './script-command';
import {zipCommand} from './zip-command';
import {initCommand} from './init-command';
import type {InitOptions,InitServices} from './init-command';
import {directoryDemoSource,defaultDemoSource,defaultDemoRoot,installLocal,nukeLocal} from '@laoban/init/local';

export interface CommandServices {
    readonly changes?:typeof localGitChanges;
    readonly gitSnapshot?:typeof localGitSnapshot;
    readonly updateAccess:(root:string)=>UpdateAccess;
    readonly cleanup:CleanupAccess;
    readonly executors: ExecutorRegistry;
    readonly init:InitServices;
    readonly scriptOutput?:ByteOutput;
    readonly sessionStores:(root:string)=>{sessions:SessionStore;logs:InstanceLogStore};
    readonly observationStore:(root:string)=>ObservationStore;
    readonly observationSource:(root:string)=>ObservationSource;
    readonly platform: () => string;
    readonly currentSession?:()=>string|undefined;
    readonly inheritedSession?:()=>import('@laoban/session').InheritedSession|undefined;
    readonly cwd: () => string;
    readonly output: Output;
    readonly error: Output;
    readonly loadProject: LoadProject;
    readonly loadWorkspace: LoadWorkspace;
    readonly configFiles: LocalFileAccess;
    readonly zip: (context: ExecutionContext, directory: string) => Promise<void>;
}
export function registerCommands<C>(cli: CliTypeclass<C>, root: C, services: CommandServices): void {
    for (const option of [
        {flags: '--metrics', description: 'Display metrics'},
        {flags: '--profile', description: 'Display profiling summary'},
        {flags: '--debug', description: 'Display debugging'},
        {flags: '--focus <systems>', description: 'Comma-separated observation systems (' + Object.keys(observationSystems).join(', ') + '; default: all)'}
    ]) cli.option(root, option.flags, option.description);

    registerCommand(cli, root, {
        name: 'zip', description: 'Archive selected files in the enclosing Git working tree',
        options: [{flags: '--directory <path>', description: 'Directory within the Git working tree'}],
        action: async (_args: [], options: {directory?: string}) =>
            runWithObservability(cli.options<GlobalOptions>(root), services.output, context =>
                services.zip(context, options.directory ?? services.cwd()))
    });
    registerCommand(cli,root,{
        name:'init',description:'Initialise a project from a packaged or local demo',
        arguments:[{syntax:'[name]',description:'Project directory name (default: demo name); . uses the parent itself'}],
        options:[
            {flags:'--directory <path>',description:'Parent directory (default: current directory)'},
            {flags:'--demo <name>',description:'Demo name (default: typescript)'},
            {flags:'--demo-typescript',description:'Alias for --demo typescript'},
            {flags:'--demo-root <path>',description:'Read live demos from this catalogue directory'},
            {flags:'--list',description:'List available demos without writing files'},
            {flags:'--all',description:'Initialise every available demo as a separate named child'},
            {flags:'--force',description:'Replace matching ordinary files; preserve unrelated files'},
            {flags:'--nuke',description:'DELETE all contents of selected project directories before init; requires --force and explicit --directory'}
        ],
        action:async([name]:[string?],options:InitOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>initCommand(context,services.error,services.cwd(),services.init,options,name))
    });
    registerCommand(cli,root,{
        name:'clean',description:'Remove Laoban session history, status, profile, results and local logs',
        options:[
            {flags:'--directory <path>',description:'Start workspace discovery here'},
            {flags:'-d, --dry-run',description:'List removals without changing files'},
            {flags:'--dryRun',description:'Alias for --dry-run'}
        ],
        action:async(_args:[],options:CleanOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>cleanCommand(context,services.error,services.configFiles,services.cleanup,services.cwd,options))
    });
    const config = cli.command(root, 'config');
    cli.description(config, 'Inspect recursive configuration contributions');
    const configOptions = [
        {flags:'--directory <directory>', description:'Start discovery in this directory'},
        {flags:'--file <file>', description:'Root file relative to start (default: nearest .laoban/laoban.yaml)'},
        {flags:'--json', description:'Emit JSON instead of human-readable output'}
    ];
    for (const name of ['tree','view'] as const) registerCommand(cli,config,{
        name,description:name==='tree'?'Show source reference tree':'Show authored, canonical, merged or effective configuration',
        options:[...configOptions,...(name==='tree'?[
            {flags:'--no-reduction',description:'Keep redundant parent edges'}
        ]:[
            {flags:'--stage <stage>',description:'fragments, canonical (default), merged or effective'},
            {flags:'--context <file>',description:'YAML or JSON dictionary for merged or effective views'}
        ])],
        action:async (_args:[],options:ConfigOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>inspectConfig(context,services.error,services.configFiles,services.cwd,name,options,services.executors?.syntax))
    });
    const admin = cli.command(root, 'admin');
    cli.description(admin, 'Inspect and maintain Laoban projects');
    registerCommand(cli,admin,{
        name:'clean-empty',description:'Preview directories without visible content (including hidden content in deleted trees)',
        options:[
            {flags:'--directory <path>',description:'Scan starting here (default: current directory)'},
            {flags:'--all',description:'Include Git-ignored directories'},
            {flags:'--nuke',description:'Actually delete selected trees including hidden entries (default: dry run)'}
        ],
        action:async(_args:[],options:CleanEmptyOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>cleanEmptyCommand(context,services.error,services.configFiles,services.cleanup,services.cwd,options))
    });
    const listingOptions = [
        {flags: '--directory <directory>', description: 'Start discovery in this directory (default: current directory)'},
        {flags: '-m, --module <pattern>', description: 'Select by logical module name (case-sensitive regex)'},
        {flags: '-c, --component <pattern>', description: 'Select by component name (case-sensitive regex)'},
        {flags: '--project <pattern>', description: 'Select by logical project name (case-sensitive regex)'},
        {flags: '--folder <pattern>', description: 'Select by workspace-relative module directory (case-sensitive regex, forward slashes)'},
        {flags: '--json', description: 'Emit JSON instead of a table'}
    ];
    registerCommand(cli,root,{
        name:'update',description:'Update managed root and module files from templates',
        options:[...listingOptions,{flags:'-a, --all',description:'Select across the workspace even from inside a module'},
            {flags:'-d, --dry-run',description:'Preview changes without writing files'},{flags:'--dryRun',description:'Alias for --dry-run'},
            {flags:'--patch',description:'Increment the release patch version'},
            {flags:'--minor',description:'Increment the release minor version'},
            {flags:'--major',description:'Increment the release major version'},
            {flags:'--alpha',description:'Select or increment the alpha prerelease'},
            {flags:'--beta',description:'Select or increment the beta prerelease'},
            {flags:'--rc',description:'Select or increment the release candidate'},
            {flags:'--release',description:'Remove the prerelease suffix without bumping the base version'},
            {flags:'--set-version <version>',description:'Set the exact project release version'}],
        action:async(_args:[],options:UpdateOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>updateCommand(context,services,options))
    });
    for (const name of ['modules', 'components'] as const) registerCommand(cli, admin, {
        name, description: name === 'modules' ? "List the project's modules by component" : "List the project's components and module counts",
        options: listingOptions,
        action: async (_args: [], options: ListingOptions) =>
            runWithObservability(cli.options<GlobalOptions>(root), services.output, context =>
                listModules(context, services.error, services.loadProject, services.cwd, name, options))
    });
    registerCommand(cli, admin, {
        name: 'module-graph', description: 'Inspect module dependencies and cycles across the workspace',
        options: [...listingOptions, {flags: '--no-reduction', description: 'Keep redundant dependency edges for diagnostics (default: transitive reduction)'}],
        action: async (_args: [], options: ModuleGraphOptions) =>
            runWithObservability(cli.options<GlobalOptions>(root), services.output, context =>
                inspectModuleGraph(context, services.error, services.loadProject, services.cwd, options))
    });
    for (const name of ['variables', 'scripts'] as const) registerCommand(cli, admin, {
        name, description: name === 'variables' ? 'Show each selected module’s evaluation variables' : 'Inspect resolved script definitions for each selected module',
        options: [...listingOptions.map(option => option.flags === '--json'
            ? {...option, description: 'Emit JSON rather than indented YAML'} : option),
            ...(name === 'variables' ? [{flags: '--full', description: 'Show the complete evaluation dictionary'}] : [])],
        action: async (_args: [], options: VariablesOptions) =>
            runWithObservability(cli.options<GlobalOptions>(root), services.output, context =>
                inspectModuleKnowledge(context, services.error, services.loadWorkspace, services.cwd, name, options))
    });
    registerCommand(cli, admin, {
        name:'templates', description:'Inspect named templates and effective inheritance',
        options:[{flags:'--directory <directory>',description:'Start workspace discovery here'},
            {flags:'--json',description:'Emit JSON instead of YAML'}],
        action:async(_args:[],options:{directory?:string;json?:boolean})=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>
                inspectTemplates(context,services.error,services.loadWorkspace,services.cwd,options))
    });
    for (const name of ['status','profile','metrics'] as const) registerCommand(cli,admin,{
        name,description:name==='status'?'Inspect latest recorded execution status':name==='profile'?'Inspect historical execution durations':'Summarise recorded numeric metrics and timings',
        options:[...listingOptions.map(option=>option.flags.startsWith('--folder')?
            {...option,description:'Select by recorded working directory (case-sensitive regex)'}:option),
            {flags:'--script <name>',description:'Exact leaf script name'},
            {flags:'--invocation <name>',description:'Exact root invocation name'},
            {flags:'--session <id>',description:'Select one recorded session (or current inside an execution)'},
            ...(name==='metrics'?[]:[{flags:'--full',description:'Show individual records instead of summaries'}]),
            ...(name==='status'?[{flags:'--failed',description:'Show only latest failed sessions'}]:name==='profile'?[
                {flags:'--last <count>',description:'Recent sessions per directory and script (default: 10)'},
                {flags:'--successful',description:'Use only successful sessions'},
                {flags:'--sort <order>',description:'directory (default), last, mean, min or max'}
            ]:[])],
        action:async(_args:[],options:HistoryOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>
                inspectHistory(context,services.error,services.configFiles,services.observationSource,services.cwd,name,options,services.currentSession?.(),services.inheritedSession?.()?.root))
    });
    registerCommand(cli,admin,{
        name:'sessions',description:'List recorded session history (latest 10 by default)',
        options:[
            {flags:'--directory <directory>',description:'Start workspace discovery here'},
            {flags:'--last <count>',description:'Maximum matching sessions (default: 10)'},
            {flags:'--all',description:'Show all matching sessions'},
            {flags:'--command <pattern>',description:'Filter displayed command (case-sensitive regex)'},
            {flags:'--status <status>',description:'passed, failed or unknown'},
            {flags:'--failed',description:'Only failed sessions'},
            {flags:'--successful',description:'Only successful sessions'},
            {flags:'--dirty',description:'Only sessions with uncommitted changes'},
            {flags:'--clean',description:'Only sessions known to be clean'},
            {flags:'--message <text>',description:'Case-insensitive substring of full commit message'},
            {flags:'--commit <sha>',description:'Commit SHA or hexadecimal prefix'},
            {flags:'--session <id>',description:'Exact session identifier'},
            {flags:'--json',description:'Emit full recorded history as JSON'}
        ],
        action:async(_args:[],options:SessionHistoryOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>inspectSessionHistory(context,services,options))
    });
    registerCommand(cli, admin, {
        name: 'systems', description: 'List available observation systems',
        action: async () => {
            // Validate global options consistently, even for this read-only command.
            await runWithObservability(cli.options<GlobalOptions>(root), services.output, async context => {
                for (const [name, description] of Object.entries(observationSystems))
                    context.output(name + ': ' + description + '\n');
            });
        }
    });
    const scriptOptions = [...listingOptions,
        {flags:'-a, --all',description:'Select across the workspace even from inside a module'},
        {flags:'--make',description:'Validate impacted modules (default; where configured)'},
        {flags:'--build',description:'Request full selected validation; retain native incremental state'},
        {flags:'--failing',description:'Retry only modules with a latest failed status for this script or its composed scripts'},
        {flags:'-d, --dry-run',description:'Show resolved commands without executing'},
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
    cli.helpAfter(root,'\nConfigured scripts can also be invoked directly: laoban <script> [args...]');

}
export const nativeCommandServices = (output: Output, error: Output, scriptOutput?:ByteOutput): CommandServices => {
    const executors=nativeExecutors();
    return {updateAccess:localUpdateAccess,cleanup:{...nativeFileAccess,readText:readLocalTextFile},changes:localGitChanges,gitSnapshot:localGitSnapshot,cwd: () => process.cwd(), platform:()=>process.platform,currentSession:()=>process.env[sessionEnvironmentVariable],inheritedSession:()=>inheritedSession(process.env), executors, output, error, init:{source:root=>root===undefined?defaultDemoSource():directoryDemoSource(root),install:installLocal,nuke:(directory,plan,root)=>nukeLocal(directory,plan,[defaultDemoRoot,...(root===undefined?[]:[root])])}, sessionStores:root=>({sessions:localSessionStore(root),logs:localInstanceLogStore(root)}), observationStore:localObservationStore, observationSource:localObservationStore, ...(scriptOutput?{scriptOutput}:{}), zip: zipCommand,
        loadProject: discoverLocalProject, configFiles: localFileAccess, loadWorkspace: directory=>loadLocalWorkspace(directory,executors.syntax)};
};
