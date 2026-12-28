import {runCommandApplication} from '@laoban/cli-commander';
import type {Output} from '@laoban/observability';
import type {LauncherOutput} from '@laoban/cli-transport';
export type {LauncherOutput} from '@laoban/cli-transport';
import type {ByteOutput} from '@laoban/session';
import {nativeCommandServices,registerCommands} from './commands';
import type {CommandServices} from './commands';
import {projectScriptHelp} from './project-script-help';

export type CommandServicesFactory=(output:Output,error:Output,scriptOutput:ByteOutput)=>CommandServices;

export function runLaoban(args:readonly string[],output:LauncherOutput,
                          createServices:CommandServicesFactory=nativeCommandServices):Promise<number>{
    return runCommandApplication(args,output,createServices,registerCommands,projectScriptHelp);
}
