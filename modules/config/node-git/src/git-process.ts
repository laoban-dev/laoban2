import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
export const execute=promisify(execFile);
export const gitAt=(directory:string,env?:NodeJS.ProcessEnv)=>async(...args:string[])=>(await execute('git',['--no-optional-locks','-C',directory,...args],
    {encoding:'utf8',maxBuffer:32*1024*1024,windowsHide:true,...(env?{env}:{})})).stdout;

/** Send exact bytes to one Git invocation. Preserve Git's exit code/stderr
 * even if it closes stdin early on failure. A successful exit must also
 * have received its input without stream errors. */
export const gitInputAt=(directory:string,env?:NodeJS.ProcessEnv)=>(input:Uint8Array|string,...args:string[])=>new Promise<string>((resolve,reject)=>{
    let inputError:Error|undefined;
    const child=execFile('git',['--no-optional-locks','-C',directory,...args],
        {encoding:'utf8',maxBuffer:32*1024*1024,windowsHide:true,...(env?{env}:{})},
        (error,stdout,stderr)=>error?reject(Object.assign(error,{stdout,stderr})):inputError?reject(inputError):resolve(stdout));
    child.stdin!.on('error',error=>{inputError=error;});
    child.stdin!.end(input);
});
