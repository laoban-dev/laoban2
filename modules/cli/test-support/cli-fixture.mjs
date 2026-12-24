// Shared fixtures for the cli integration test files.
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import { fileURLToPath } from "node:url";

const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];

// Exercise the real Commander parser and native services without loading the CLI
// launcher in a separate Node process for every assertion. Each invocation owns
// its services, output and working directory; never change process.cwd/env.
async function runCli(cwd,args,overrides={}){
    const require=createRequire(import.meta.url);
    const {runCommander}=require('@laoban/cli-commander');
    const {nativeCommandServices,registerCommands}=require('../src/commands');
    const {ErrorsException}=require('@laoban/errors');
    const stdout=[],stderr=[];
    const output={writeOut:text=>stdout.push(Buffer.from(text)),writeErr:text=>stderr.push(text)};
    const services={...nativeCommandServices(output.writeOut,output.writeErr,async bytes=>{stdout.push(Buffer.from(bytes));}),cwd:()=>cwd,...overrides};
    let status;
    try{
        status=await runCommander({name:'laoban',description:'Manage multi-module projects (Laoban 2)'},
            (cli,root)=>registerCommands(cli,root,services),args,output);
    }catch(error){
        status=1;
        if(error instanceof ErrorsException)for(const problem of error.errors)output.writeErr('Error: '+problem+'\n');
        else output.writeErr((error instanceof Error?error.message:String(error))+'\n');
    }
    return {status,code:status,stdout:Buffer.concat(stdout).toString('utf8'),stderr:stderr.join('')};
}

// Use this for assertions about the real process boundary (e.g. OS-relative cwd).
function runCliProcess(cwd,args){
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    return spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd,encoding:'utf8',timeout:60000});
}

export {sourcePreload,runCli,runCliProcess};
