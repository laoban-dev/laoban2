import {spawn} from 'node:child_process';
import {lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {missing} from './files';

async function installationScript(name:string):Promise<string>{
    for(const file of [join(__dirname,name),join(__dirname,'../../../../docs/worker',name)]){
        try{if((await lstat(file)).isFile())return file;}catch(e){if(!missing(e))throw e;}
    }
    throw Error('Installation script missing: '+name);
}
export const poolBootstrapPath=()=>installationScript('install-laoban-worker.ps1');
export const poolToolInstallerPath=()=>installationScript('install-laoban.ps1');

export interface WorkerSetupOptions {
    readonly enrolment?:string;
    readonly winSwPath?:string;
}
export type WorkerSetupRunner=(args:readonly string[],output:(text:string)=>void,error:(text:string)=>void)=>Promise<void>;
export const runWorkerSetup:WorkerSetupRunner=(args,output,error)=>{
    if(process.platform!=='win32')throw Error('Worker service setup requires Windows');
    return new Promise((resolve,reject)=>{
        const child=spawn('powershell.exe',[...args],{windowsHide:true,stdio:['ignore','pipe','pipe']});
        child.stdout.setEncoding('utf8').on('data',output);
        child.stderr.setEncoding('utf8').on('data',error);
        child.once('error',reject);
        child.once('close',code=>code===0?resolve():reject(Error('Worker setup failed (PowerShell exit '+code+')')));
    });
};
/** The CLI reuses the shipped installer, never the executable script from an
 * enrolment directory. The caller has installed the ordinary toolchain already. */
export async function setupWorker(options:WorkerSetupOptions,output:(text:string)=>void,error:(text:string)=>void,run=runWorkerSetup,cwd=process.cwd()):Promise<void>{
    const enrolment=resolve(cwd,options.enrolment??'enrolment.json');
    try{if(!(await lstat(enrolment)).isFile())throw Error('Expected an ordinary enrolment JSON file');}
    catch(e){if(missing(e))throw Error('No enrolment.json found; run from the protected enrolment directory or use --enrolment <path>');throw e;}
    const script=await poolBootstrapPath();
    await poolToolInstallerPath();
    await run(['-NoProfile','-NonInteractive','-File',script,'-Enrollment',enrolment,'-RequirePrerequisites',
        ...(options.winSwPath?['-WinSwPath',resolve(cwd,options.winSwPath)]:[])],output,error);
}
