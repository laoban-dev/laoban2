import {spawn} from 'node:child_process';
import {lstat} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {hostname} from 'node:os';
import {validName} from '@laoban/manager';
import {windowsAdministrator} from './pool-network';
import {requireElevation} from './elevation';
import {createInterface} from 'node:readline/promises';
import {loadMachine,machineConfigPath} from './config';
import {communicationPath} from './login-worker';
import {missing,readJson} from './files';

async function installationScript(name:string):Promise<string>{
    for(const file of [join(__dirname,name),join(__dirname,'../../../../docs/worker',name)]){
        try{if((await lstat(file)).isFile())return file;}catch(e){if(!missing(e))throw e;}
    }
    throw Error('Installation script missing: '+name);
}
export const poolBootstrapPath=()=>installationScript('install-laoban-worker.ps1');
export const poolToolInstallerPath=()=>installationScript('install-laoban.ps1');
export const poolServiceAccessPath=()=>installationScript('configure-laoban-service-access.ps1');

export interface WorkerSetupOptions {
    readonly enrolment?:string;
    readonly directory?:string;
    readonly name?:string;
    readonly smbUser?:string;
    readonly winSwPath?:string;
    readonly managedPool?:boolean;
    readonly configureAccess?:'worker'|'manager';
}
export type WorkerSetupRunner=(args:readonly string[],output:(text:string)=>void,error:(text:string)=>void)=>Promise<void>;
const quote=(value:string)=>"'"+value.replace(/'/g,"''")+"'";
export function workerSetupPowerShellArgs(args:readonly string[]):string[]{
    const fileIndex=args.indexOf('-File'),file=args[fileIndex+1];
    if(fileIndex<0||!file)throw Error('Missing trusted service installer');
    const switches=new Set(['-RequirePrerequisites','-ManagedPool']);
    const valued=new Set(['-WinSwPath','-Enrollment','-Name','-CommunicationDirectory','-SmbUser','-ConfigureAccess']);
    const parameters:string[]=[];
    for(let i=fileIndex+2;i<args.length;i++){
        const flag=args[i]!;
        if(switches.has(flag)){parameters.push(flag);continue;}
        if(!valued.has(flag)||i+1>=args.length)throw Error('Invalid installer parameter: '+flag);
        parameters.push(flag,quote(args[++i]!));
    }
    const command="try { $ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; & ([ScriptBlock]::Create([IO.File]::ReadAllText("+quote(file)+"))) -InstallerDirectory "+quote(dirname(file))+" "+parameters.join(' ')+"; exit 0 } catch { Write-Host $_.Exception.Message; exit 1 }";
    return ['-NoProfile',...(args.includes('-Interactive')?[]:['-NonInteractive']),'-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')];
}
export const runWorkerSetup:WorkerSetupRunner=(args,output,error)=>{
    if(process.platform!=='win32')throw Error('Worker service setup requires Windows');
    return new Promise((resolve,reject)=>{
        const interactive=args.includes('-Interactive');
        const child=spawn('powershell.exe',workerSetupPowerShellArgs(args),{windowsHide:!interactive,stdio:interactive?'inherit':['ignore','pipe','pipe']});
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
    if(options.managedPool)await poolServiceAccessPath();
    const common=['-NoProfile',...(options.smbUser||options.managedPool?['-Interactive']:['-NonInteractive']),'-File',script,'-RequirePrerequisites',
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
        ...(options.smbUser?['-SmbUser',options.smbUser]:[]),...(options.managedPool?['-ManagedPool']:[]),...(options.configureAccess?['-ConfigureAccess',options.configureAccess]:[])],output,error);
}

/** The supported setup selects a host once, then retains the machine configuration. */
export async function setupManagedWorker(directory:string|undefined,output:(text:string)=>void,error:(text:string)=>void):Promise<void>{
    await requireElevation({administrator:windowsAdministrator,report:m=>output(m+'\n')});
    const existing=await readJson<{communication:string}>(machineConfigPath());
    if(!directory&&!existing){
        if(!process.stdin.isTTY)throw Error('Specify --directory with the development PC name');
        const reader=createInterface({input:process.stdin,output:process.stdout});
        try{directory=await reader.question('Development PC name or shared communication directory: ');}
        finally{reader.close();}
    }
    await setupWorker({directory:communicationPath(directory??existing!.communication),managedPool:true},output,error);
}

/** Optional repair of an existing Windows credential, without changing service setup. */
export async function configureManagedAccess(role:'worker'|'manager',output:(text:string)=>void,error:(text:string)=>void):Promise<void>{
    if(role!=='worker'&&role!=='manager')throw Error('Choose worker or manager');
    await requireElevation({administrator:windowsAdministrator,report:m=>output(m+'\n')});
    const m=await loadMachine(machineConfigPath());
    if(m.poolAccess!=='windows')throw Error('Expected a managed Windows pool installation');
    await setupWorker({directory:m.communication,name:m.name,managedPool:true,configureAccess:role},output,error);
}
