import {spawn} from 'node:child_process';
import {lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {hostname} from 'node:os';
import {validName} from '@laoban/manager';
import {windowsAdministrator} from './pool-network';
import {requireElevation} from './elevation';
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
    readonly directory?:string;
    readonly name?:string;
    readonly smbUser?:string;
    readonly winSwPath?:string;
}
export type WorkerSetupRunner=(args:readonly string[],output:(text:string)=>void,error:(text:string)=>void)=>Promise<void>;
export const runWorkerSetup:WorkerSetupRunner=(args,output,error)=>{
    if(process.platform!=='win32')throw Error('Worker service setup requires Windows');
    return new Promise((resolve,reject)=>{
        const interactive=args.includes('-SmbUser');
        const child=spawn('powershell.exe',[...args],{windowsHide:!interactive,stdio:interactive?'inherit':['ignore','pipe','pipe']});
        child.stdout?.setEncoding('utf8').on('data',output);
        child.stderr?.setEncoding('utf8').on('data',error);
        child.once('error',reject);
        child.once('close',code=>code===0?resolve():reject(Error('Worker setup failed (PowerShell exit '+code+')')));
    });
};
/** Install from the shipped script, with no per-machine enrolment record. */
export async function setupWorker(options:WorkerSetupOptions,output:(text:string)=>void,error:(text:string)=>void,run=runWorkerSetup,cwd=process.cwd(),administrator=run===runWorkerSetup?windowsAdministrator:async()=>true):Promise<void>{
    await requireElevation({administrator,report:message=>output(message+'\n')});
    const script=await poolBootstrapPath();
    await poolToolInstallerPath();
    const common=['-NoProfile',...(options.smbUser?[]:['-NonInteractive']),'-File',script,'-RequirePrerequisites',
        ...(options.winSwPath?['-WinSwPath',resolve(cwd,options.winSwPath)]:[])];
    if(options.enrolment){
        if(options.directory||options.name||options.smbUser)throw Error('Choose direct setup or legacy enrolment, not both');
        const enrolment=resolve(cwd,options.enrolment);
        if(!(await lstat(enrolment)).isFile())throw Error('Expected an ordinary enrolment JSON file');
        return run([...common,'-Enrollment',enrolment],output,error);
    }
    if(!options.directory||!/^\\\\[^\\]+\\[^\\]+$/.test(options.directory))throw Error('Use --directory "\\\\HOST\\worker-communication" (UNC share root)');
    const name=options.name??hostname().toLowerCase();
    if(!validName(name))throw Error('Invalid worker name; use --name with lowercase letters, digits and hyphens');
    await run([...common,'-Name',name,'-CommunicationDirectory',options.directory,
        ...(options.smbUser?['-SmbUser',options.smbUser]:[])],output,error);
}
