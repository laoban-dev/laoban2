import {spawn} from 'node:child_process';
import {initPool,publishManagedPool,readPool,poolConfigured,nativePoolOptions} from './pool';
import type {PoolOptions} from './pool';
import {requireElevation} from './elevation';
import {installationScript,quotePowerShell} from './worker-setup';

export type HostAccessAction='setup'|'add'|'remove'|'status';
const commands:Record<HostAccessAction,string>={setup:'Set-HostAccess',add:'Add-HostAccess',remove:'Remove-HostAccess',status:'Show-HostAccess'};
export const validAccessName=(name:string)=>/^[a-z0-9][a-z0-9-]{0,15}$/.test(name);
export function hostAccessPowerShellArgs(script:string,root:string,action:HostAccessAction,name?:string):string[]{
    const q=quotePowerShell;
    const argument=action==='add'||action==='remove'?name:root;
    if(!argument||((action==='add'||action==='remove')&&!validAccessName(argument)))throw Error('Use an access name of up to 16 lowercase letters, digits or hyphens (e.g. worker01)');
    const command="try { $ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; . ([ScriptBlock]::Create([IO.File]::ReadAllText("+q(script)+"))); "+commands[action]+' '+q(argument)+"; exit 0 } catch { Write-Host $_.Exception.Message; exit 1 }";
    return ['-NoProfile',...(action==='add'?[]:['-NonInteractive']),'-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')];
}
export type HostAccessRunner=(root:string,action:HostAccessAction,name?:string)=>Promise<void>;
export const runHostAccess:HostAccessRunner=async(root,action,name)=>{
    if(process.platform!=='win32')throw Error('Windows workgroup access administration requires Windows');
    if(action==='add'&&!process.stdin.isTTY)throw Error('Run access add in an interactive PowerShell terminal for the Windows password prompts');
    const args=hostAccessPowerShellArgs(await installationScript('access.ps1'),root,action,name);
    await new Promise<void>((resolve,reject)=>{
        const child=spawn('powershell.exe',args,{stdio:'inherit'});
        child.once('error',reject);
        child.once('close',code=>code===0?resolve():reject(Error('Windows access '+action+' failed (PowerShell exit '+code+'). Correct the reported problem and retry.')));
    });
};
export async function administerHostAccess(action:HostAccessAction,name: string|undefined,options:PoolOptions=nativePoolOptions(),run=runHostAccess):Promise<void>{
    if((action==='add'||action==='remove')&&(!name||!validAccessName(name)))throw Error('Use an access name of up to 16 lowercase letters, digits or hyphens (e.g. worker01)');
    await requireElevation(options);
    if(run===runHostAccess&&action==='add'&&!process.stdin.isTTY)throw Error('Run access add in an interactive PowerShell terminal for the Windows password prompts');
    if(action==='setup'||action==='add'){
        const pool=await initPool(options);
        await publishManagedPool(pool);
        await run(pool.root,'setup');
        if(action==='add')await run(pool.root,'add',name);
        return;
    }
    const pool=await readPool(options.root);
    if(!pool||!await poolConfigured(pool))throw Error('No managed host pool. Run laoban admin worker access setup.');
    await run(pool.root,action,name);
}
