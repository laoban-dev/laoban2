import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,listingOptions} from '@laoban/command-support';
import type {GlobalOptions,ListingPresentationOptions} from '@laoban/command-support';
import type {Output} from '@laoban/observability';
import type {ExecutionContext} from '@laoban/observability';
import {zipCommand} from './zip-command';
import type {WalkProjectFilesWith} from '@laoban/directory-walker';

export interface ZipCommandServices {
    readonly cwd:()=>string;
    readonly output:Output;
    readonly error:Output;
    readonly zip:(context:ExecutionContext,directory:string)=>Promise<void>;
}

export function registerZipCommands<C>(cli:CliTypeclass<C>,root:C,services:ZipCommandServices):void{
    registerCommand(cli, root, {
        name: 'zip', description: 'Archive selected files in the enclosing Git working tree',
        options: [{flags: '--directory <path>', description: 'Directory within the Git working tree'}],
        action: async (_args: [], options: {directory?: string}) =>
            runWithObservability(cli.options<GlobalOptions>(root), services.output, context =>
                services.zip(context, options.directory ?? services.cwd()))
    });
}

export const nativeZipServices=(walkProjectFilesWith:WalkProjectFilesWith):Pick<ZipCommandServices,'zip'>=>({zip:(context,directory)=>zipCommand(context,directory,walkProjectFilesWith)});
export * from './zip-command';
