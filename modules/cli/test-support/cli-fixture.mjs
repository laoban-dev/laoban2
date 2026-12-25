// Shared fixtures for the cli integration test files.
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import { fileURLToPath } from "node:url";

const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];

// Exercise the real Commander parser and native services without loading the CLI
// launcher in a separate Node process for every assertion. Each invocation owns
// its services, output and working directory; never change process.cwd/env.
async function runCli(cwd,args,overrides={},formats){
    const {nativeCommandServices}=createRequire(import.meta.url)('../src/commands');
    const {runLaoban}=createRequire(import.meta.url)('../src/launcher');
    const stdout=[],stderr=[];
    const status=await runLaoban(args,{
        writeOut:text=>stdout.push(Buffer.from(text)),
        writeErr:text=>stderr.push(text),
        writeBytes:async bytes=>{stdout.push(Buffer.from(bytes));}
    },(output,error,scriptOutput)=>({...nativeCommandServices(output,error,scriptOutput,formats),cwd:()=>cwd,...overrides}));
    return {status,code:status,stdout:Buffer.concat(stdout).toString('utf8'),stderr:stderr.join('')};
}

// Use this for assertions about the real process boundary (e.g. OS-relative cwd).
function runCliProcess(cwd,args){
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    return spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd,encoding:'utf8',timeout:60000});
}

export {sourcePreload,runCli,runCliProcess};
