// Shared fixtures for the cli integration test files.
import {runCommandFixture} from '../../commands/support/test-support/command-fixture.mjs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import { fileURLToPath } from "node:url";

const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];

// Exercise the real Commander parser and native services without loading the CLI
// launcher in a separate Node process for every assertion. Each invocation owns
// its services, output and working directory; never change process.cwd/env.
async function runCli(cwd,args,overrides={},formats){
    const {nativeCommandServices,registerCommands}=createRequire(import.meta.url)('../src/commands');
    return runCommandFixture(args,(cli,root,output,scriptOutput)=>{
        const services={...nativeCommandServices(output.writeOut,output.writeErr,scriptOutput,formats),cwd:()=>cwd,...overrides};
        registerCommands(cli,root,services);
    });
}

// Use this for assertions about the real process boundary (e.g. OS-relative cwd).
function runCliProcess(cwd,args){
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    return spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd,encoding:'utf8',timeout:60000});
}

export {sourcePreload,runCli,runCliProcess};
