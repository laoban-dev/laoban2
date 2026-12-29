import {spawn} from 'node:child_process';

/** Parameters, including secrets, travel on stdin, never in argv or PowerShell
 * source. Report only the operation label, not possibly secret-bearing stderr. */
export type PowerShellInput=(operation:string,script:string,input:unknown)=>Promise<string>;
export const runPoolPowerShell:PowerShellInput=(operation,script,input)=>{
    if(process.platform!=='win32')throw Error('Windows pool provisioning requires Windows');
    return new Promise((resolve,reject)=>{
        const command="$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::InputEncoding=[Text.Encoding]::UTF8; $p=[Console]::In.ReadToEnd() | ConvertFrom-Json; "+script;
        const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
            {windowsHide:true,stdio:['pipe','pipe','pipe']});
        let stdout='',ended=false;
        const finish=(error?:Error)=>{
            if(ended)return;ended=true;clearTimeout(timer);
            if(error)reject(error);else resolve(stdout.trim());
        };
        const timer=setTimeout(()=>{child.kill();finish(Error(operation+' timed out'));},60_000);
        child.stdout.setEncoding('utf8');child.stdout.on('data',s=>{stdout+=s;});
        child.stderr.resume();
        child.on('error',()=>finish(Error(operation+' could not start PowerShell')));
        child.on('close',code=>finish(code===0?undefined:Error(operation+' failed (PowerShell exit '+code+'); check Windows permissions, existing resources and network policy')));
        child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(input));
    });
};
