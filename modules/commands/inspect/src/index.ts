import type {ComplexityLanguage} from '@laoban/source-analysis';
import {validateCommand} from './validate-command';
import type {ValidateOptions} from './validate-command';
import type {UpdateAccess} from '@laoban/generation';
import {registerDebtCommands} from './debt-command';
import {architectureCommand} from './architecture-command';
import type {ArchitectureOptions} from './architecture-report';
import {qualityCheckCommand,ratchetCommand} from './quality-command';
import {qualityStatusCommand} from './quality-status';
import type {QualityStatusOptions} from './quality-status';
import type {QualityOptions,RatchetOptions} from './quality-command';
import type {ArchitectureSources,LanguageAcquirer} from '@laoban/architecture';
import {errors} from '@laoban/errors';
import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,listingOptions,reportOutcome} from '@laoban/command-support';
import type {GlobalOptions,ListingPresentationOptions} from '@laoban/command-support';
import type {Output} from '@laoban/observability';
import {inspectConfig} from './config-command';
import type {ConfigOptions} from './config-command';
import {inspectModuleGraph} from './module-graph';
import type {ModuleGraphOptions} from './module-graph';
import {listModules} from './module-listing';
import type {ListingOptions,LoadProject} from './module-listing';
import {inspectModuleKnowledge,inspectTemplates} from './module-knowledge';
import type {LoadWorkspace,VariablesOptions} from './module-knowledge';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import type {ExecutorSyntax} from '@laoban/script-config';
import {standardExecutorSyntax} from '@laoban/script-config';

export interface InspectCommandServices {
    readonly updateAccess?:(root:string)=>UpdateAccess;
    readonly cwd:()=>string;
    readonly output:Output;
    readonly error:Output;
    readonly configFiles:LocalFileAccess;
    readonly formats:StructuredFileFormats;
    readonly architectureSources?:ArchitectureSources;
    readonly architectureLanguages?:()=>ReadonlyMap<string,LanguageAcquirer>;
    readonly complexityLanguages?:()=>ReadonlyMap<string,ComplexityLanguage>;
    readonly replaceQualityFile?:(file:string,text:string)=>Promise<void>;
    readonly createQualityReport?:(file:string,text:string)=>Promise<void>;
    readonly loadProject:LoadProject;
    readonly loadWorkspace:LoadWorkspace;
    readonly executors?:{readonly syntax:ExecutorSyntax};
}

export function registerInspectCommands<C>(cli:CliTypeclass<C>,root:C,services:InspectCommandServices,parent:C=root,hidden=false):void{
    registerDebtCommands(cli, root, services,parent,hidden);
    const config = cli.command(parent, 'config', [], hidden);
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
            context=>inspectConfig(context,services.error,services.configFiles,services.cwd,name,options,services.formats,services.executors?.syntax))
    });
}
export function registerInspectAdminCommands<C>(cli:CliTypeclass<C>,root:C,admin:C,services:InspectCommandServices):void{
    const quality=cli.command(admin,'quality');
    cli.description(quality,'Review and maintain workspace quality');
    registerCommand(cli,quality,{
        name:'status',description:'Show component quality and drill down to modules',
        options:[{flags:'--directory <directory>',description:'Start workspace discovery here'},
            ...listingOptions.filter(o=>o.flags.startsWith('-m,')||o.flags.startsWith('-c,')||o.flags==='--json'),
            {flags:'--top <count>',description:'Maximum architecture findings and hotspots per metric/category (default 5)'},
            {flags:'--full',description:'Include monitored source indicators in the matrix'},
            {flags:'--color',description:'Colour quality cells for terminal viewing'}],
        action:async(_args:[],options:QualityStatusOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>qualityStatusCommand(context,services,options))
    });
    registerQualityMetricsCommands(cli,root,quality,services,false);
    registerCommand(cli,admin,{
        name:'validate',description:'Validate project workflow requirements without executing commands',
        options:[{flags:'--directory <directory>',description:'Start workspace discovery here'},
            {flags:'--full',description:'Show individual findings'},{flags:'--json',description:'Emit structured validation findings'}],
        action:async(_args:[],options:ValidateOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>validateCommand(context,services,options))
    });
    registerCommand(cli, admin, {
        name:'architecture', description:'Check enabled workspace architecture policies',
        options:[{flags:'--directory <directory>',description:'Start workspace discovery here'},
            {flags:'--by <group>',description:'Group the text report by component (default), module or defect'},
            {flags:'--summary',description:'Show counts without individual findings'},
            {flags:'--json',description:'Emit structured architecture findings'}],
        action:async(_args:[],options:ArchitectureOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>
                architectureCommand(context,services,options))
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
                inspectModuleGraph(services.configFiles.paths,context, services.error, services.loadProject, services.cwd, options))
    });
    for (const name of ['variables', 'scripts'] as const) registerCommand(cli, admin, {
        name, description: name === 'variables' ? 'Show each selected module’s evaluation variables' : 'Inspect resolved script definitions for each selected module',
        options: [...listingOptions.map(option => option.flags === '--json'
            ? {...option, description: 'Emit JSON rather than indented YAML'} : option),
            ...(name === 'variables' ? [{flags: '--full', description: 'Show the complete evaluation dictionary'}] : [])],
        action: async (_args: [], options: VariablesOptions) =>
            runWithObservability(cli.options<GlobalOptions>(root), services.output, context =>
                inspectModuleKnowledge(services.configFiles.paths,context, services.error, services.loadWorkspace, services.cwd, name, options, services.formats))
    });
    registerCommand(cli, admin, {
        name:'templates', description:'Inspect named templates and effective inheritance',
        options:[{flags:'--directory <directory>',description:'Start workspace discovery here'},
            {flags:'--json',description:'Emit JSON instead of YAML'}],
        action:async(_args:[],options:{directory?:string;json?:boolean})=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>
                inspectTemplates(services.configFiles.paths,context,services.error,services.loadWorkspace,services.cwd,options,services.formats))
    });
}

/** Share the quality handlers with hidden compatibility paths on historical
 * metrics; its flags/action remain available when no subcommand is supplied. */
export function registerQualityMetricsCommands<C>(cli:CliTypeclass<C>,root:C,metrics:C,services:InspectCommandServices,hidden=true):void{
    const directory={flags:'--directory <directory>',description:'Start workspace discovery here'};
    // Commander consumes shared options on the parent metrics command. Merge
    // those presentation options explicitly and prohibit history selectors:
    // quality measurements are always for the entire workspace.
    const parentOptions=(check=false)=>{
        const parent=cli.options<Record<string,unknown>>(metrics);
        for(const key of [...(check?[]:['module','component']),'project','folder','script','invocation','session','compare','against'])
            if(parent[key]!==undefined)reportOutcome(errors('Quality metrics require a complete workspace; --'+key+' is a history selector'),services.error);
        return parent as QualityOptions;
    };
    registerCommand(cli,metrics,{
        name:'check',hidden,description:'Measure and enforce configured workspace quality metrics',
        options:[directory,...(hidden?[]:listingOptions.filter(o=>o.flags.startsWith('-m,')||o.flags.startsWith('-c,'))),{flags:'--json',description:'Emit complete structured quality evidence'},
            {flags:'--record',description:'Write the result for the calling script to acquire'},
            {flags:'--by <group>',description:'Complexity text grouping: component (default) or module'},
            {flags:'--top <count>',description:'Complexity hotspots per metric (default 5; 0 hides hotspots)'}],
        action:async(_args:[],options:QualityOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>qualityCheckCommand(context,services,{...parentOptions(true),...options}))
    });
    registerCommand(cli,metrics,{
        name:'ratchet',hidden,description:'Explicitly maintain ratchet baselines in metrics.yaml',
        options:[directory,{flags:'--initial',description:'Initialise uninitialised ratchets'},
            {flags:'--tighten',description:'Keep improvements; never relax a baseline'},
            {flags:'--force',description:'Reset baselines, accepting measured regressions'}],
        action:async(_args:[],options:RatchetOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>{
                const parent=parentOptions();
                if(parent.json)reportOutcome(errors('--json is not supported for ratchet maintenance'),services.error);
                return ratchetCommand(context,services,{...parent,...options});
            })
    });
}

export const nativeInspectServices=(configFiles:LocalFileAccess,loadProject:LoadProject,loadWorkspace:LoadWorkspace,formats:StructuredFileFormats,syntax:ExecutorSyntax=standardExecutorSyntax)=>({configFiles,loadProject,loadWorkspace,formats,executors:{syntax}});
export * from './config-command';
export * from './module-listing';
export * from './module-graph';
export * from './module-knowledge';

export * from './architecture-command';
