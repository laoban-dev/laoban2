import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import type {Output} from '@laoban/observability';
import type {LocalFileAccess} from '@laoban/config-discovery';
import type {ObservationSource,InheritedSession,SessionLogPaths,SessionDataAccess} from '@laoban/session';
import type {ProjectFragment} from '@laoban/module-discovery';
import type {ErrorsOr} from '@laoban/errors';
import type {ReadDirectoryEntries} from '@laoban/filesystem';
import {listingOptions,runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {inspectLogs} from './log-command';
import type {LogOptions} from './log-command';
import {inspectHistory} from './history-command';
import type {HistoryOptions} from './history-command';
import {inspectSessionHistory} from './session-history-command';
import type {SessionHistoryOptions} from './session-history-command';

export interface HistoryCommandServices {
    readonly configFiles: LocalFileAccess;
    readonly sessionData:SessionDataAccess;
    readonly logPaths:SessionLogPaths;
    readonly loadProject?: (root:string)=>Promise<ErrorsOr<ProjectFragment>>;
    readonly list: ReadDirectoryEntries;
    readonly observationSource: (root:string)=>ObservationSource;
    readonly cwd: ()=>string;
    readonly output: Output;
    readonly error: Output;
    readonly currentSession?: ()=>string|undefined;
    readonly inheritedSession?: ()=>InheritedSession|undefined;
}

/** Register only the historical inspection commands, without the application or native services. */
export function registerHistoryCommands<C>(cli:CliTypeclass<C>,root:C,admin:C,services:HistoryCommandServices):C{
    for(const [parent,hidden] of [[admin,false],[root,true]] as const)registerCommand(cli,parent,{
        name:'log',hidden,description:'Inspect session logs',
        arguments:[{syntax:'[session]',description:'Exact session ID or substring (default: latest)'}],
        options:[
            {flags:'-p, --package <name>',description:'Exact package name (including shared producer logs)'},
            {flags:'--failure',description:'Display recorded failure report Markdown instead of logs'},
            {flags:'--path <path>',description:'Replay one exact session-relative log path (requires session selector)'},
            {flags:'--session <id>',description:'Exact session ID or substring; newest match wins'},
            {flags:'--directory <directory>',description:'Start workspace discovery here'}
        ],
        action:async([session]:[string?],options:LogOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>inspectLogs(context,services,options,session))
    });
    let metricsCommand:C;
    for (const name of ['status','profile','metrics'] as const){
        const command=registerCommand(cli,admin,{
        name,description:name==='status'?'Inspect latest recorded execution status':name==='profile'?'Inspect historical execution durations':'Summarise recorded numeric metrics and timings',
        options:[...listingOptions.map(option=>option.flags.startsWith('--folder')?
            {...option,description:'Select by recorded working directory (case-sensitive regex)'}:option),
            {flags:'--script <name>',description:'Exact leaf script name'},
            {flags:'--invocation <name>',description:'Exact root invocation name'},
            {flags:'--session <id>',description:'Select one recorded session (or current inside an execution)'},
            ...(name==='metrics'?[
                {flags:'--compare',description:'Compare quality snapshots (default script: qualityCheck) with the preceding verified revision'},
                {flags:'--against <id>',description:'Compare against this exact earlier session instead'}
            ]:[{flags:'--full',description:'Show individual records instead of summaries'}]),
            ...(name==='status'?[{flags:'--failed',description:'Show only latest failed sessions'}]:name==='profile'?[
                {flags:'--operation <system>',description:'Inspect recorded Git process counts and durations (git)'},
                {flags:'--timeline',description:'Show actual workspace command intervals and overlapping groups (latest matching step)'},
                {flags:'--critical-path',description:'Estimate the longest dependency chain from one workspace execution (default script: compile)'},
                {flags:'--last <count>',description:'Recent sessions per directory, script and step (default: 10)'},
                {flags:'--successful',description:'Use only successful sessions'},
                {flags:'--sort <order>',description:'directory (default), last, mean, min or max'}
            ]:[])],
        action:async(_args:[],options:HistoryOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>
                inspectHistory(context,services.error,services.configFiles,services.sessionData,services.logPaths,services.observationSource,services.cwd,name,options,services.currentSession?.(),services.inheritedSession?.()?.root,services.loadProject))
        });
        if(name==='metrics')metricsCommand=command;
    }
    registerCommand(cli,admin,{
        name:'sessions',description:'List recorded session history (latest 10 by default)',
        options:[
            {flags:'--directory <directory>',description:'Start workspace discovery here'},
            {flags:'--last <count>',description:'Maximum matching sessions (default: 10)'},
            {flags:'--all',description:'Show all matching sessions'},
            {flags:'--command <pattern>',description:'Filter displayed command (case-sensitive regex)'},
            {flags:'--status <status>',description:'passed, failed, unknown or timed-out'},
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
    return metricsCommand!;
}

export * from './history-command';
export * from './session-history-command';
export * from './log-command';

export {historyTable} from './history-format';
