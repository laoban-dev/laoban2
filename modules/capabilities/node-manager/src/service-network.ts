import {randomUUID} from 'node:crypto';
import {readFile,writeFile,rename,rm,copyFile,lstat,readdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import type {Machine} from './config';
import {missing,readJson,writeJson} from './files';
import {runPoolPowerShell} from './pool-powershell';
import type {PowerShellInput} from './pool-powershell';
interface Credential {readonly user:string;readonly password:string}
export const serviceCredentialFile=(root:string,manager:boolean)=>manager?join(root,'manager-private','network.json'):join(root,'worker-network.json');
export async function probeWorkerDirectory(directory:string):Promise<void>{
    const file=join(directory,'.laoban-probe-'+randomUUID()),next=file+'.renamed';
    try{
        await writeFile(file,'probe',{flag:'wx'});
        await rename(file,next);
        if(await readFile(next,'utf8')!=='probe')throw Error('Readback mismatch');
    }finally{await rm(file,{force:true});await rm(next,{force:true});}
}
/** Called by the actual service process (and the worker stop command).
 * Mapping is scoped to the service logon session; no global or persistent drive
 * mappings, guest auth, or secret-bearing command-line arguments. */
export async function connectMachineShares(m:Machine,manager:boolean,run:PowerShellInput=runPoolPowerShell,verify=probeWorkerDirectory):Promise<void>{
    if(m.poolAccess==='windows')return connectWindowsShares(m,manager,run,verify);
    const credential=await readJson<Credential>(serviceCredentialFile(m.root,manager));
    if(!credential)return; // existing domain / manually configured installations
    if(typeof credential.user!=='string'||!credential.user||typeof credential.password!=='string'||!credential.password)
        throw Error('Invalid service SMB credential');
    const shares=manager&&m.management.startsWith('\\\\')?[m.communication,m.management]:[m.communication];
    for(const share of shares){
        if(!/^\\\\[^\\]+\\[^\\]+$/.test(share))throw Error('Expected UNC share root for managed SMB authentication');
        try{await verify(share);continue;}catch{/* establish authenticated mapping below */}
        await run('Authenticate service to SMB share',`
New-SmbMapping -RemotePath $p.share -UserName $p.user -Password $p.password -Persistent $false | Out-Null
`,{share,...credential});
        await verify(share);
    }
}

export const windowsAccessFile=(root:string,manager:boolean)=>manager?join(root,'manager-private','network.dpapi'):join(root,'worker-network.dpapi');
export const accessStatusFile=(m:Machine,manager:boolean)=>manager?join(m.root,'manager-access.json'):join(m.root,'worker-run','worker-access.json');
interface AccessStatus {role:string;identity:string;ok:boolean;message:string}
export const readAccessStatus=(m:Machine,manager:boolean)=>readJson<AccessStatus>(accessStatusFile(m,manager));

async function copyTrust(source:string,target:string):Promise<void>{
    if(!(await lstat(source)).isFile())throw Error('Expected an ordinary management trust file');
    try{await copyFile(source,target,constants.COPYFILE_EXCL);}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    if(!(await lstat(target)).isFile()||!(await readFile(source)).equals(await readFile(target)))throw Error('Management trust differs; inspect the host and local keys');
}
async function verifyWindowsShares(m:Machine,manager:boolean,verify:typeof probeWorkerDirectory):Promise<void>{
    await verify(m.communication);
    if(manager){await verify(join(m.management,'managers'));return;}
    // Fail closed if the execution identity can read the privileged share.
    const readable=await readdir(m.management).then(()=>true,e=>{
        if(['EACCES','EPERM','ENOENT'].includes((e as NodeJS.ErrnoException).code??''))return false;
        throw e;
    });
    if(readable)throw Error('Worker can read the management share; grant only the worker role');
}
/** Optional operating-system credential provisioning is separate from worker setup.
 * Windows DPAPI protects the credential at rest; no plaintext credentials are
 * written to disk or passed in process arguments. The service's actual logon
 * context owns its nonpersistent SMB connection. */
async function connectWindowsShares(m:Machine,manager:boolean,run:PowerShellInput,verify:typeof probeWorkerDirectory):Promise<void>{
    const role=manager?'manager':'worker',identity=manager?'LocalSystem':m.workerAccount;
    const status=accessStatusFile(m,manager),credential=windowsAccessFile(m.root,manager);
    const record=(ok:boolean,message:string)=>writeJson(status,{role,identity,ok,message},rename);
    try{
        try{await verifyWindowsShares(m,manager,verify);}
        catch(first){
            try{if(!(await lstat(credential)).isFile())throw Error('Invalid protected Windows credential file');}
            catch(e){if(missing(e))throw first;throw e;}
            await run('Authenticate '+role+' to Windows shares',String.raw`
Add-Type -AssemblyName System.Security
$bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($p.file),$null,[Security.Cryptography.DataProtectionScope]::LocalMachine)
try {
 $credential=[Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
 foreach ($share in $p.shares) {
  New-SmbMapping -RemotePath $share -UserName $credential.user -Password $credential.password -Persistent $false | Out-Null
 }
} finally { [Array]::Clear($bytes,0,$bytes.Length) }
`,{file:credential,shares:manager?[m.communication,m.management]:[m.communication]});
            await verifyWindowsShares(m,manager,verify);
        }
        if(manager){
            await copyTrust(join(m.management,'trust','control-public.pem'),m.managementPublicKey);
            await copyTrust(join(m.management,'trust','evidence-private.pem'),m.evidencePrivateKey);
        }
        await record(true,'Share access verified');
    }catch(e){
        const message=role+' ('+identity+') cannot access '+m.communication+(manager?' and '+m.management:'')+'. Check Windows authentication and the host role permissions. '+(e instanceof Error?e.message:String(e));
        await record(false,message);
        throw Error(message);
    }
}
