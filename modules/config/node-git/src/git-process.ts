import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
export const execute=promisify(execFile);
export const gitAt=(directory:string,env?:NodeJS.ProcessEnv)=>async(...args:string[])=>(await execute('git',['--no-optional-locks','-C',directory,...args],
    {encoding:'utf8',maxBuffer:32*1024*1024,windowsHide:true,...(env?{env}:{})})).stdout;
