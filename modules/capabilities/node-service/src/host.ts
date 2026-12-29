import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as sleep} from 'node:timers/promises';
import type {ServiceStatus} from '@laoban/service';
import {validServiceId} from './configuration';

export type WindowsService={readonly state:Exclude<ServiceStatus,'absent'>;readonly pathName:string};
export type WinSwCommand='install'|'uninstall'|'start'|'stop';
export interface WinSwHost {
    readonly query:(id:string,timeoutMs:number)=>Promise<WindowsService|undefined>;
    readonly command:(executable:string,command:WinSwCommand,timeoutMs:number)=>Promise<void>;
    readonly now:()=>number;
    readonly sleep:(ms:number)=>Promise<void>;
}

const exec=promisify(execFile);
const windowsOnly=()=>{if(process.platform!=='win32')throw Error('WinSW service administration requires Windows');};
async function powershell(command:string,timeoutMs:number):Promise<string>{
    windowsOnly();
    return (await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',
        "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "+command],
        {encoding:'utf8',windowsHide:true,timeout:timeoutMs,maxBuffer:256*1024})).stdout;
}

export function decodeWindowsService(output:string):WindowsService|undefined{
    const result:unknown=JSON.parse(output.trim());
    if(result===null)return undefined;
    if(!result||typeof result!=='object')throw Error('Invalid Windows service query result');
    const {State,PathName}=result as Record<string,unknown>;
    if(typeof PathName!=='string'||!PathName.trim())throw Error('Missing Windows service executable path');
    switch(State){
        case 'Stopped':return {state:'stopped',pathName:PathName};
        case 'Start Pending':return {state:'starting',pathName:PathName};
        case 'Running':return {state:'running',pathName:PathName};
        case 'Stop Pending':return {state:'stopping',pathName:PathName};
        default:throw Error('Unsupported Windows service state: '+String(State));
    }
}

export const nativeWinSwHost:WinSwHost={
    query:async(id,timeout)=>{
        if(!validServiceId(id))throw Error('Invalid Windows service ID');
        return decodeWindowsService(await powershell(
            '$s=Get-CimInstance -ClassName Win32_Service -Filter "Name=\''+id+'\'"; '+
            'if ($null -eq $s) { "null" } else { $s | Select-Object State,PathName | ConvertTo-Json -Compress }',timeout));
    },
    command:async(executable,command,timeout)=>{
        // WinSW 2.x can prompt for UAC. Require elevation instead of letting
        // an unattended child pop a dialog or hang awaiting approval.
        const start=performance.now();
        const elevated=await powershell(
            '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
            Math.min(timeout,10_000));
        if(elevated.trim()!=='True')throw Error('Run WinSW administration from an elevated terminal');
        const remaining=Math.floor(timeout-(performance.now()-start));
        if(remaining<=0)throw Error('WinSW command timed out before execution');
        await exec(executable,[command],{encoding:'utf8',windowsHide:true,timeout:remaining,maxBuffer:256*1024});
    },
    now:()=>performance.now(),
    sleep:ms=>sleep(ms)
};
