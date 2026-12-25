import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,listingOptions} from '@laoban/command-support';
import type {GlobalOptions,ListingPresentationOptions} from '@laoban/command-support';
import type {Output} from '@laoban/observability';
import {updateCommand} from './update-command';
import type {UpdateOptions} from './update-command';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {standardFileFormats} from '@laoban/config-discovery';
import {localFileAccess} from '@laoban/config-discovery/local';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import {loadLocalWorkspace} from '@laoban/module-discovery/local';
import type {ErrorsOr} from '@laoban/errors';
import type {UpdateAccess} from '@laoban/generation';
import {localUpdateAccess} from '@laoban/generation/local';
import {standardExecutorSyntax} from '@laoban/script-config';
import type {ExecutorSyntax} from '@laoban/script-config';

export interface UpdateCommandServices {
    readonly cwd:()=>string;
    readonly output:Output;
    readonly error:Output;
    readonly configFiles:LocalFileAccess;
    readonly loadWorkspace:(directory:string)=>Promise<ErrorsOr<LoadedWorkspace>>;
    readonly formats:StructuredFileFormats;
    readonly updateAccess:(root:string)=>UpdateAccess;
}

export function registerUpdateCommands<C>(cli:CliTypeclass<C>,root:C,services:UpdateCommandServices):void{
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
}

export const nativeUpdateServices=(syntax:ExecutorSyntax=standardExecutorSyntax,formats:StructuredFileFormats=standardFileFormats())=>({configFiles:localFileAccess,loadWorkspace:(directory:string)=>loadLocalWorkspace(directory,syntax,formats),formats,updateAccess:localUpdateAccess});
export * from './update-command';
