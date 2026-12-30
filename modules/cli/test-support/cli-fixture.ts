// Shared fixtures for the cli integration test files.
import {spawnSync} from 'node:child_process';
import type {SpawnSyncReturns} from 'node:child_process';
import {resolve} from 'node:path';
import type {StructuredFileFormats} from '@laoban/config-discovery';
import {nativeCommandServices} from '../src/commands';
import type {CommandServices} from '../src/commands';
import {runLaoban} from '../src/launcher';

export const sourcePreload=['--conditions=development',require.resolve('ts-node/dist/bin.js'),'--transpile-only', '--project',resolve(__dirname,'../../../tsconfig.json')];

export interface CliFixtureResult {
    readonly status:number;
    readonly code:number;
    readonly stdout:string;
    readonly stderr:string;
}

// Exercise the real Commander parser and native services without loading the CLI
// launcher in a separate Node process for every assertion. Each invocation owns
// its services, output and working directory; never change process.cwd/env.
export async function runCli(cwd:string,args:readonly string[],overrides:Partial<CommandServices>={},formats?:StructuredFileFormats):Promise<CliFixtureResult>{
    const stdout:Buffer[]=[],stderr:string[]=[];
    const status=await runLaoban(args,{
        writeOut:text=>{stdout.push(Buffer.from(text));},
        writeErr:text=>{stderr.push(text);},
        writeBytes:async bytes=>{stdout.push(Buffer.from(bytes));}
    },(output,error,scriptOutput)=>({...nativeCommandServices(output,error,scriptOutput,formats,undefined,overrides.discoverPool??(async()=>undefined)),cwd:()=>cwd,...overrides}));
    return {status,code:status,stdout:Buffer.concat(stdout).toString('utf8'),stderr:stderr.join('')};
}

// Use this for assertions about the real process boundary (e.g. OS-relative cwd).
export function runCliProcess(cwd:string,args:readonly string[]):SpawnSyncReturns<string>{
    const cli=resolve(__dirname,'../src/index.ts');
    return spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd,encoding:'utf8',timeout:60000});
}
