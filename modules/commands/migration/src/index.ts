import {migrationComplete} from './migration-complete';
import type {MigrationCompleteOptions} from './migration-complete';
import type {CompletionAccess} from './migration-complete-plan';
import {migrationDevelopment} from './migration-development';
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
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import type {ErrorsOr} from '@laoban/errors';
import type {Output} from '@laoban/observability';
import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {standardExecutorSyntax} from '@laoban/script-config';
import type {ExecutorSyntax} from '@laoban/script-config';

export type LoadWorkspace=(directory:string)=>Promise<ErrorsOr<LoadedWorkspace>>;
export interface MigrationCommandServices {
    readonly cwd:()=>string;
    readonly output:Output;
    readonly error:Output;
    readonly configFiles:LocalFileAccess;
    readonly migrationPaths:MigrationPaths;
    readonly migrationWorkflowSource?:MigrationWorkflowSource;
    readonly loadProposedMigrationWorkspace?:(root:string,files:LocalFileAccess)=>ReturnType<LoadWorkspace>;
    readonly packageManagerMigrationAccess?:(root:string)=>PackageManagerMigrationAccess;
    readonly discoverPnpmVersion?:DiscoverPnpmVersion;
    readonly completionAccess?:CompletionAccess;
    readonly migrationAccess?:(root:string)=>MigrationAccess;
    readonly updateAccess?:(root:string)=>UpdateAccess;
    readonly legacyResources:ReadonlyMap<string,string>;
    readonly formats:StructuredFileFormats;
    readonly loadWorkspace:LoadWorkspace;
    readonly executors?:{readonly syntax:ExecutorSyntax};
}

export const nativeMigrationServices=(configFiles:LocalFileAccess,loadWorkspace:LoadWorkspace,formats:StructuredFileFormats,migrationPaths:MigrationPaths,syntax:ExecutorSyntax=standardExecutorSyntax)=>({configFiles,loadWorkspace,formats,migrationPaths,legacyResources:bundledLegacyResources,executors:{syntax}});

export function registerMigrationCommands<C>(cli:CliTypeclass<C>,root:C,admin:C,services:MigrationCommandServices):void{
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
        name:'development',description:'Supply missing project identity and task delivery configuration without reconverting the project',
        options:[{flags:'-d, --directory <directory>',description:'Start project discovery here'},
            {flags:'--dry-run',description:'Preview development configuration repair without writing files'},
            {flags:'--dryRun',description:'Alias for --dry-run'},
            {flags:'--json',description:'Emit structured repair report'}],
        action:async(_args:[],options:MigrationConvertOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,async context=>{await migrationDevelopment(context,services,options);})
    });
    registerCommand(cli,migration,{
        name:'complete',description:'Validate conversion and remove known Laoban 1 artifacts',
        options:[{flags:'-d, --directory <directory>',description:'Start project discovery here'},
            {flags:'--dry-run',description:'Preview all removals without changing files'},
            {flags:'--dryRun',description:'Alias for --dry-run'},
            {flags:'--json',description:'Emit structured cleanup plan'}],
        action:async(_args:[],options:MigrationCompleteOptions)=>
            runWithObservability(cli.options<GlobalOptions>(root),services.output,async context=>{await migrationComplete(context,services,options);})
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

}
