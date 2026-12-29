import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {hostname,platform} from 'node:os';
import {promisify} from 'node:util';

export type BootEvidence =
    | {kind:'linux';host:string;id:string}
    | {kind:'windows';host:string;record:number;time:number};

const bootId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positiveInteger=(value:unknown)=>Number.isSafeInteger(value)&&Number(value)>0;
export function validBootEvidence(value:unknown):value is BootEvidence{
    if(!value||typeof value!=='object')return false;
    const b=value as Record<string,unknown>;
    if(typeof b.host!=='string'||!b.host)return false;
    if(b.kind==='linux')return typeof b.id==='string'&&bootId.test(b.id);
    return b.kind==='windows'&&positiveInteger(b.record)&&positiveInteger(b.time);
}

export function previousBoot(old:unknown,current:BootEvidence):boolean{
    if(!validBootEvidence(old)||old.host!==current.host)return false;
    if(old.kind==='linux'&&current.kind==='linux')return old.id.toLowerCase()!==current.id.toLowerCase();
    if(old.kind==='windows'&&current.kind==='windows')return current.record>old.record&&current.time>old.time;
    return false;
}

/** Evidence of an OS boot, not process age or a missing heartbeat. */
export async function nativeBootEvidence():Promise<BootEvidence|undefined>{
    try{
        const host=hostname();
        if(platform()==='linux'){
            const evidence={kind:'linux',host,id:(await readFile('/proc/sys/kernel/random/boot_id','utf8')).trim()};
            return validBootEvidence(evidence)?evidence:undefined;
        }
        if(platform()==='win32'){
            const command="$e=Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Kernel-General';Id=12} -MaxEvents 1 -ErrorAction Stop; @{record=$e.RecordId;time=([DateTimeOffset]$e.TimeCreated).ToUnixTimeMilliseconds()} | ConvertTo-Json -Compress";
            const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{timeout:10000,windowsHide:true});
            const evidence={...JSON.parse(stdout),kind:'windows',host};
            return validBootEvidence(evidence)?evidence:undefined;
        }
    }catch{/* No positive proof: ownership must fail closed. */}
    return undefined;
}
