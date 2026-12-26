import type {SpawnSyncReturns} from 'node:child_process';
import type {StructuredFileFormats} from '@laoban/config-discovery';
import type {CommandServices} from '../src/commands.js';

export const sourcePreload:string[];
export function runCli(cwd:string,args:readonly string[],overrides?:Partial<CommandServices>,formats?:StructuredFileFormats):
    Promise<{status:number;code:number;stdout:string;stderr:string}>;
export function runCliProcess(cwd:string,args:readonly string[]):SpawnSyncReturns<string>;
