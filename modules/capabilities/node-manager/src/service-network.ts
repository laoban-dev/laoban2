import {randomUUID} from 'node:crypto';
import {readFile,writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import type {Machine} from './config';
import {readJson} from './files';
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
