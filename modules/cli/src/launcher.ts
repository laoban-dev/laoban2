import {runCommandApplication} from '@laoban/cli-commander';
import type {Output} from '@laoban/observability';
import type {LauncherOutput} from '@laoban/cli-transport';
export type {LauncherOutput} from '@laoban/cli-transport';
import type {ByteOutput} from '@laoban/session';
import {nativeCommandServices,registerCommands} from './commands';
import type {CommandServices} from './commands';
import {projectScriptHelp} from './project-script-help';

export type CommandServicesFactory=(output:Output,error:Output,scriptOutput:ByteOutput)=>CommandServices;

// Only standalone aliases are rewritten; script arguments are left untouched.
function versionArguments(args:readonly string[]):readonly string[]{
    const [command,...rest]=args.filter(arg=>arg!=='--clip');
    return rest.length===0&&(command==='--version'||command==='-V')
        ?args.map(arg=>arg===command?'version':arg):args;
}

export function runLaoban(args:readonly string[],output:LauncherOutput,
                          createServices:CommandServicesFactory=nativeCommandServices):Promise<number>{
    return runCommandApplication(versionArguments(args),output,createServices,registerCommands,projectScriptHelp);
}
