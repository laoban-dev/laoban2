import {runCommandFixture} from './command-fixture.mjs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export function commandFixture(url){
    const require=createRequire(url);
    const {registerCommands,nativeCommandServices}=require('./commands.cjs');
    const cli=fileURLToPath(new URL('./entry.cjs',url));
    const sourcePreload=['--conditions=development',require.resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../../tsconfig.json',url))];
    const runCli=(cwd,args,overrides={})=>runCommandFixture(args,(transport,root,output,scriptOutput)=>
        registerCommands(transport,root,{...nativeCommandServices(output.writeOut,output.writeErr,scriptOutput),cwd:()=>cwd,...overrides}));
    const runCliProcess=(cwd,args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd,encoding:'utf8',timeout:60000});
    return {runCli,runCliProcess,sourcePreload,cli};
}
