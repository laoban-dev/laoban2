import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export function commandFixture(url){
    const require=createRequire(url);
    const {registerCommands,nativeCommandServices}=require('./commands.cjs');
    const {runCommandApplication}=createRequire(import.meta.url)('@laoban/cli-commander');
    const cli=fileURLToPath(new URL('./entry.cjs',url));
    const sourcePreload=['--conditions=development',require.resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../../tsconfig.json',url))];
    const runCli=async(cwd,args,overrides={},formats)=>{
        const stdout=[],stderr=[];
        const status=await runCommandApplication(args,{
            writeOut:text=>stdout.push(Buffer.from(text)),writeErr:text=>stderr.push(text),
            writeBytes:async bytes=>{stdout.push(Buffer.from(bytes));}
        },(output,error,scriptOutput)=>({...nativeCommandServices(output,error,scriptOutput,formats),cwd:()=>cwd,...overrides}),
        (cli,root,services)=>{cli.option(root,'--clip','Also copy stdout to the system clipboard');registerCommands(cli,root,services);});
        return {status,code:status,stdout:Buffer.concat(stdout).toString('utf8'),stderr:stderr.join('')};
    };
    const runCliProcess=(cwd,args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd,encoding:'utf8',timeout:60000});
    return {runCli,runCliProcess,sourcePreload,cli};
}
