import {nativeArchitectureSources} from '@laoban/architecture-local';
import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import type {Output} from '@laoban/observability';
import {observationSystems,observationOptions,runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {registerZipCommands,nativeZipServices} from '@laoban/command-zip';
import type {ZipCommandServices} from '@laoban/command-zip';
import {registerInitCommands,nativeInitServices} from '@laoban/command-init';
import type {InitCommandServices} from '@laoban/command-init';
import {registerCleanCommands,registerCleanAdminCommands,nativeCleanServices} from '@laoban/command-clean';
import type {CleanCommandServices} from '@laoban/command-clean';
import {registerInspectCommands,registerInspectAdminCommands,nativeInspectServices} from '@laoban/command-inspect';
import type {InspectCommandServices} from '@laoban/command-inspect';
import {registerUpdateCommands,nativeUpdateServices} from '@laoban/command-update';
import type {UpdateCommandServices} from '@laoban/command-update';
import {registerScriptCommands,nativeScriptServices} from '@laoban/command-script';
import type {ScriptCommandServices} from '@laoban/command-script';
import {registerHistoryCommands,copyLocalClipboard} from '@laoban/command-history';
import type {HistoryCommandServices} from '@laoban/command-history';
import {nativeExecutors} from '@laoban/execution/local';
import {standardFileFormats} from '@laoban/config-discovery';
import type {StructuredFileFormats} from '@laoban/config-discovery';
import type {ByteOutput} from '@laoban/session';

export type CommandServices=ZipCommandServices & InitCommandServices & CleanCommandServices &
    InspectCommandServices & UpdateCommandServices & ScriptCommandServices & Omit<HistoryCommandServices,'list'>;

export function registerCommands<C>(cli:CliTypeclass<C>,root:C,services:CommandServices):void{
    for(const option of observationOptions)cli.option(root,option.flags,option.description);
    registerZipCommands(cli,root,services);
    registerInitCommands(cli,root,services);
    registerCleanCommands(cli,root,services);
    registerInspectCommands(cli,root,services);
    const admin=cli.command(root,'admin');
    cli.description(admin,'Inspect and maintain Laoban projects');
    registerCleanAdminCommands(cli,root,admin,services);
    registerUpdateCommands(cli,root,services);
    registerInspectAdminCommands(cli,root,admin,services);
    registerHistoryCommands(cli,root,admin,{configFiles:services.configFiles,loadProject:services.loadProject,list:directory=>services.cleanup.list(directory),
        observationSource:services.observationSource,cwd:services.cwd,output:services.output,error:services.error,
        ...(services.copyToClipboard?{copyToClipboard:services.copyToClipboard}:{}),
        ...(services.currentSession?{currentSession:services.currentSession}:{}),
        ...(services.inheritedSession?{inheritedSession:services.inheritedSession}:{})});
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
    registerScriptCommands(cli,root,services);
}

export const nativeCommandServices=(output:Output,error:Output,scriptOutput?:ByteOutput,formats:StructuredFileFormats=standardFileFormats()):CommandServices=>{
    const executors=nativeExecutors();
    const inspect=nativeInspectServices(executors.syntax,formats);
    return {...nativeZipServices(),...nativeInitServices(),...inspect,
        architectureSources:nativeArchitectureSources(inspect.configFiles),
        architectureLanguages:()=>new Map([['typescript',(require('@laoban/architecture-typescript') as typeof import('@laoban/architecture-typescript')).typescriptArchitecture]]),
        ...nativeUpdateServices(executors.syntax,formats),...nativeScriptServices(executors,formats),...nativeCleanServices(),
        cwd:()=>process.cwd(),output,error,copyToClipboard:copyLocalClipboard,...(scriptOutput?{scriptOutput}:{})};
};
