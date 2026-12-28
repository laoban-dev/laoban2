import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,listingOptions} from '@laoban/command-support';
import type {GlobalOptions,ListingPresentationOptions} from '@laoban/command-support';
import type {Output} from '@laoban/observability';
import type {ExecutionContext} from '@laoban/observability';
import {zipCommand} from './zip-command';
import type {ReviewSnapshot} from './zip-command';
import type {WalkProjectFilesWith} from '@laoban/directory-walker';
import type {FindRoot,FileSource,ArchiveWriter} from '@laoban/zip';

export interface ZipCommandServices {
    readonly cwd:()=>string;
    readonly output:Output;
    readonly error:Output;
    readonly zip:(context:ExecutionContext,directory:string)=>Promise<void>;
}

export function registerZipCommands<C>(cli:CliTypeclass<C>,root:C,services:ZipCommandServices,parent:C=root,hidden=false):void{
    registerCommand(cli, parent, {
        name: 'zip', hidden, description: 'Archive selected files in the enclosing Git working tree',
        options: [{flags: '--directory <path>', description: 'Directory within the Git working tree'}],
        action: async (_args: [], options: {directory?: string}) =>
            runWithObservability(cli.options<GlobalOptions>(root), services.output, context =>
                services.zip(context, options.directory ?? services.cwd()))
    });
}

export const nativeZipServices=(walkProjectFilesWith:WalkProjectFilesWith,findRoot:FindRoot,localFiles:(enumerate:FileSource['listFiles'])=>FileSource,zipWriter:(clock:()=>Date)=>ArchiveWriter,reviewSnapshot?:ReviewSnapshot):Pick<ZipCommandServices,'zip'>=>({zip:(context,directory)=>zipCommand(context,directory,walkProjectFilesWith,findRoot,localFiles,zipWriter,reviewSnapshot)});
export * from './zip-command';
