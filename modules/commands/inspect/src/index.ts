import {registerDebtCommands} from './debt-command';
import {migrationAll} from './migration-all';
import type {MigrationAllOptions} from './migration-all';
import type {UpdateAccess} from '@laoban/generation';
import type {DiscoverPnpmVersion} from './migration-pnpm-version';
import {migrationStatus} from './migration-command';
import {migrationConvert} from './migration-convert';
import {migrationTemplates} from './migration-templates';
import {migrationPackageManager} from './migration-package-manager';
import type {PackageManagerMigrationAccess,PackageManagerMigrationOptions} from './migration-package-manager';
import {migrationProject} from './migration-project';
import type {MigrationProjectOptions,MigrationWorkflowSource} from './migration-project';
import type {MigrationAccess,MigrationConvertOptions} from './migration-convert';
import {bundledLegacyResources} from './legacy-common';
import type {MigrationStatusOptions} from './migration-command';
import type {MigrationPaths} from './migration-inventory';
import {architectureCommand} from './architecture-command';
import type {ArchitectureOptions} from './architecture-report';
import {qualityCheckCommand,ratchetCommand} from './quality-command';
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
    readonly cwd:()=>string;
    readonly output:Output;
    readonly error:Output;
    readonly configFiles:LocalFileAccess;
    readonly migrationPaths:MigrationPaths;
    readonly migrationWorkflowSource?:MigrationWorkflowSource;
    readonly loadProposedMigrationWorkspace?:(root:string,files:LocalFileAccess)=>ReturnType<LoadWorkspace>;
    readonly packageManagerMigrationAccess?:(root:string)=>PackageManagerMigrationAccess;
    readonly discoverPnpmVersion?:DiscoverPnpmVersion;
    readonly migrationAccess?:(root:string)=>MigrationAccess;
    readonly updateAccess?:(root:string)=>UpdateAccess;
    readonly legacyResources:ReadonlyMap<string,string>;
    readonly formats:StructuredFileFormats;
    readonly architectureSources?:ArchitectureSources;
    readonly architectureLanguages?:()=>ReadonlyMap<string,LanguageAcquirer>;
    readonly replaceQualityFile?:(file:string,text:string)=>Promise<void>;
    readonly createQualityReport?:(file:string,text:string)=>Promise<void>;
    readonly loadProject:LoadProject;
    readonly loadWorkspace:LoadWorkspace;
    readonly executors?:{readonly syntax:ExecutorSyntax};
}

export function registerInspectCommands<C>(cli:CliTypeclass<C>,root:C,services:InspectCommandServices):void{
    registerDebtCommands(cli, root, services);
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
            context=>inspectConfig(context,services.error,services.configFiles,services.cwd,name,options,services.formats,services.executors?.syntax))
    });
}
export function registerInspectAdminCommands<C>(cli:CliTypeclass<C>,root:C,admin:C,services:InspectCommandServices):void{
    const migration=cli.command(admin,'migration');
    cli.description(migration,'Inspect and convert Laoban 1 to Laoban 2 projects');
    registerCommand(cli,migration,{
        name:'all',description:'Plan and migrate all V1 metadata, templates, pnpm workspace and generated files',
        options:[{flags:'-d, --directory <directory>',description:'Start project discovery here'},
            {flags:'--dry-run',description:'Preflight every stage without writing files'},
            {flags:'--dryRun',description:'Alias for --dry-run'},
            {flags:'--full',description:'Show every stage and individual file'},
            {flags:'--json',description:'Emit a single structured migration report'},
            {flags:'--scripts <names>',description:'Comma-separated legacy script names to migrate'},
            {flags:'--test-runner <name>',description:'V2 test runner (node or jest)'},
            {flags:'--pnpm-version <version>',description:'Exact pnpm version (defaults to existing pin or installed version)'}],
        action:async(_args:[],options:MigrationAllOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>migrationAll(context,services,options))
    });
    registerCommand(cli,migration,{
        name:'status',description:'Report migration progress from the filesystem (read-only)',
        options:[{flags:'-d, --directory <directory>',description:'Start project discovery here'},
            {flags:'--full',description:'Show individual files, references and diagnostics'},
            {flags:'--diagnostics',description:'Show only errors, warnings and suggested actions'},
            {flags:'--json',description:'Emit the full structured inventory'}],
        action:async(_args:[],options:MigrationStatusOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>migrationStatus(context,services,options))
    });
    registerCommand(cli,migration,{
        name:'convert',description:'Create V2 module descriptors and version configuration without replacing files',
        options:[{flags:'-d, --directory <directory>',description:'Start project discovery here'},
            {flags:'--dry-run',description:'Preview conversion without writing files'},
            {flags:'--dryRun',description:'Alias for --dry-run'},
            {flags:'--full',description:'Show individual source and target paths'},
            {flags:'--json',description:'Emit the structured conversion report'}],
        action:async(_args:[],options:MigrationConvertOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,async context=>{await migrationConvert(context,services,options);})
    });
    registerCommand(cli,migration,{
        name:'templates',description:'Convert legacy templates into .laoban/templates',
        options:[{flags:'-d, --directory <directory>',description:'Start project discovery here'},
            {flags:'--dry-run',description:'Preview conversion without writing files'},
            {flags:'--dryRun',description:'Alias for --dry-run'},
            {flags:'--full',description:'Show individual planned files'},
            {flags:'--json',description:'Emit structured conversion report'}],
        action:async(_args:[],options:MigrationConvertOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,async context=>{await migrationTemplates(context,services,options);})
    });
    registerCommand(cli,migration,{
        name:'project',description:'Convert legacy project configuration and install standard V2 workflows',
        options:[{flags:'-d, --directory <directory>',description:'Start project discovery here'},
            {flags:'--dry-run',description:'Preview conversion without writing files'},
            {flags:'--dryRun',description:'Alias for --dry-run'},
            {flags:'--full',description:'Show planned files, property names and omitted scripts'},
            {flags:'--json',description:'Emit structured conversion report'},
            {flags:'--scripts <names>',description:'Comma-separated legacy script names to migrate'},
            {flags:'--test-runner <name>',description:'V2 test runner (node or jest)'}],
        action:async(_args:[],options:MigrationProjectOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,async context=>{await migrationProject(context,services,options);})
    });
    registerCommand(cli,migration,{
        name:'package-manager',description:'Migrate root package metadata to pnpm and create the managed workspace template',
        options:[{flags:'-d, --directory <directory>',description:'Start project discovery here'},
            {flags:'--dry-run',description:'Preview migration without writing files'},
            {flags:'--dryRun',description:'Alias for --dry-run'},
            {flags:'--full',description:'Show planned files, workspace patterns and overrides'},
            {flags:'--json',description:'Emit structured migration report'},
            {flags:'--pnpm-version <version>',description:'Exact pnpm version (defaults to existing pin or installed version)'}],
        action:async(_args:[],options:PackageManagerMigrationOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,async context=>{await migrationPackageManager(context,services,options);})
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
                inspectModuleKnowledge(context, services.error, services.loadWorkspace, services.cwd, name, options, services.formats))
    });
    registerCommand(cli, admin, {
        name:'templates', description:'Inspect named templates and effective inheritance',
        options:[{flags:'--directory <directory>',description:'Start workspace discovery here'},
            {flags:'--json',description:'Emit JSON instead of YAML'}],
        action:async(_args:[],options:{directory?:string;json?:boolean})=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,context=>
                inspectTemplates(context,services.error,services.loadWorkspace,services.cwd,options,services.formats))
    });
}

/** Attach to the existing historical metrics command; its flags/action remain
 * available when no subcommand is supplied. */
export function registerQualityMetricsCommands<C>(cli:CliTypeclass<C>,root:C,metrics:C,services:InspectCommandServices):void{
    const directory={flags:'--directory <directory>',description:'Start workspace discovery here'};
    // Commander consumes shared options on the parent metrics command. Merge
    // those presentation options explicitly and prohibit history selectors:
    // quality measurements are always for the entire workspace.
    const parentOptions=()=>{
        const parent=cli.options<Record<string,unknown>>(metrics);
        for(const key of ['module','component','project','folder','script','invocation','session'])
            if(parent[key]!==undefined)reportOutcome(errors('Quality metrics require a complete workspace; --'+key+' is a history selector'),services.error);
        return parent as {directory?:string;json?:boolean};
    };
    registerCommand(cli,metrics,{
        name:'check',description:'Measure and enforce configured workspace quality metrics',
        options:[directory,{flags:'--json',description:'Emit complete structured quality evidence'},
            {flags:'--record',description:'Write the result for the calling script to acquire'}],
        action:async(_args:[],options:QualityOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>qualityCheckCommand(context,services,{...parentOptions(),...options}))
    });
    registerCommand(cli,metrics,{
        name:'ratchet',description:'Explicitly maintain ratchet baselines in metrics.yaml',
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

export const nativeInspectServices=(configFiles:LocalFileAccess,loadProject:LoadProject,loadWorkspace:LoadWorkspace,formats:StructuredFileFormats,migrationPaths:MigrationPaths,syntax:ExecutorSyntax=standardExecutorSyntax)=>({configFiles,loadProject,loadWorkspace,formats,migrationPaths,legacyResources:bundledLegacyResources,executors:{syntax}});
export * from './config-command';
export * from './module-listing';
export * from './module-graph';
export * from './module-knowledge';

export * from './architecture-command';
