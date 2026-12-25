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
