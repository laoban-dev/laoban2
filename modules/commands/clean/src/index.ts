import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,listingOptions} from '@laoban/command-support';
import type {GlobalOptions,ListingPresentationOptions} from '@laoban/command-support';
import type {Output} from '@laoban/observability';
import {cleanCommand,cleanEmptyCommand} from './cleanup-command';
import type {CleanupAccess,CleanOptions,CleanEmptyOptions} from './cleanup-command';
import {localFileAccess} from '@laoban/config-discovery/local';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {nativeFileAccess} from '@laoban/execution/local';
import {readLocalTextFile,readLocalBinaryFile,replaceLocalTextFile} from '@laoban/filesystem/local';

export interface CleanCommandServices {
    readonly cwd:()=>string;
    readonly output:Output;
    readonly error:Output;
    readonly configFiles:LocalFileAccess;
    readonly cleanup:CleanupAccess;
}

export function registerCleanCommands<C>(cli:CliTypeclass<C>,root:C,services:CleanCommandServices):void{
    registerCommand(cli,root,{
        name:'clean',description:'Retain recent Laoban history or remove all operational state',
        options:[
            {flags:'--directory <path>',description:'Start workspace discovery here'},
            {flags:'-d, --dry-run',description:'List removals without changing files'},
            {flags:'--dryRun',description:'Alias for --dry-run'},
            {flags:'--last <count>',description:'Keep the last N sessions and their observations (default: 10)'},
            {flags:'--full',description:'Remove all sessions, history, results and local logs'}
        ],
        action:async(_args:[],options:CleanOptions)=>runWithObservability(cli.options<GlobalOptions>(root),services.output,
            context=>cleanCommand(context,services.error,services.configFiles,services.cleanup,services.cwd,options))
    });
}
export function registerCleanAdminCommands<C>(cli:CliTypeclass<C>,root:C,admin:C,services:CleanCommandServices):void{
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
}

export const nativeCleanServices=():Pick<CleanCommandServices,'cleanup'|'configFiles'>=>({configFiles:localFileAccess,cleanup:{...nativeFileAccess,readText:readLocalTextFile,readBytes:readLocalBinaryFile,replaceText:replaceLocalTextFile}});
export * from './cleanup-command';
