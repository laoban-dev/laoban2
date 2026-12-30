import {readFile,realpath} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {type,release,arch} from 'node:os';
import type {LauncherOutput} from '@laoban/cli-transport';

export const localCwd=()=>process.cwd();
export const consoleOutput=(text:string):void=>{process.stdout.write(text);};

export function runNodeCli(run:(args:readonly string[],output:LauncherOutput)=>Promise<number>):void{
    run(process.argv.slice(2),{
        writeOut:consoleOutput,
        writeErr:text=>{process.stderr.write(text);},
        writeBytes:bytes=>new Promise<void>((resolve,reject)=>process.stdout.write(bytes,e=>e?reject(e):resolve()))
    }).then(code=>{process.exitCode=code;}).catch(error=>{
        process.stderr.write((error instanceof Error?error.message:String(error))+'\n');
        process.exitCode=1;
    });
}

/** The launcher is either source, compiled dist or the flattened npm artifact.
 * Resolve the actual executable, never the caller's working directory. */
export async function nativeLaobanVersion(entryFile=process.argv[1]):Promise<string>{
    if(!entryFile)return 'locally';
    try{
        const directory=dirname(await realpath(entryFile));
        const manifest=basename(directory)==='src'?join(directory,'..','dist','package.json'):join(directory,'package.json');
        const parsed:unknown=JSON.parse(await readFile(manifest,'utf8'));
        return typeof parsed==='object'&&parsed!==null&&'name' in parsed&&parsed.name==='laoban'&&
            'version' in parsed&&typeof parsed.version==='string'&&parsed.version.trim()?parsed.version:'locally';
    }catch{return 'locally';}
}
export const nativeRuntimeVersions=()=>({node:process.versions.node,v8:process.versions.v8,
    os:type()+' '+release(),architecture:arch()});
