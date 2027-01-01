import {spawn} from 'node:child_process';

/** Parameters, including secrets, travel on stdin, never in argv or PowerShell
 * source. Native error text is opt-in for operations without secrets. */
export type PowerShellInput=(operation:string,script:string,input:unknown,diagnostics?:'safe')=>Promise<string>;
export function poolPowerShellError(operation:string,code:number|null,stderr:string,diagnostics?:'safe'):Error{
    const detail=diagnostics==='safe'?stderr.trim():'';
    return Error(operation+' failed (PowerShell exit '+code+'); '+(detail||'check Windows permissions, existing resources and network policy'));
}
export const runPoolPowerShell:PowerShellInput=(operation,script,input,diagnostics)=>{
    if(process.platform!=='win32')throw Error('Windows pool provisioning requires Windows');
    return new Promise((resolve,reject)=>{
        const command="$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::InputEncoding=[Text.Encoding]::UTF8; $p=[Console]::In.ReadToEnd() | ConvertFrom-Json; "+script;
        const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
            {windowsHide:true,stdio:['pipe','pipe','pipe']});
        let stdout='',stderr='',ended=false;
        const finish=(error?:Error)=>{
            if(ended)return;ended=true;clearTimeout(timer);
            if(error)reject(error);else resolve(stdout.trim());
        };
        const timer=setTimeout(()=>{child.kill();finish(Error(operation+' timed out'));},60_000);
        child.stdout.setEncoding('utf8');child.stdout.on('data',s=>{stdout+=s;});
        child.stderr.setEncoding('utf8');
        child.stderr.on('data',s=>{if(diagnostics==='safe')stderr=(stderr+s).slice(0,8192);});
        child.on('error',()=>finish(Error(operation+' could not start PowerShell')));
        child.on('close',code=>finish(code===0?undefined:poolPowerShellError(operation,code,stderr,diagnostics)));
        child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(input));
    });
};

/** Run a Windows administration prompt; inputs here are non-secret identifiers.
 * The password is collected by Windows PowerShell in this process only. */
export const runInteractivePoolPowerShell:PowerShellInput=(operation,script,input)=>{
    if(process.platform!=='win32')throw Error('Windows account provisioning requires Windows');
    const parameters=JSON.stringify(input).replace(/'/g,"''");
    const command="$ErrorActionPreference='Stop'; try { $p='"+parameters+"' | ConvertFrom-Json; "+script+"; exit 0 } catch { Write-Host $_.Exception.Message; exit 1 }";
    return new Promise((resolve,reject)=>{
        const child=spawn('powershell.exe',['-NoProfile','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{stdio:'inherit'});
        child.once('error',reject);child.once('close',code=>code===0?resolve(''):reject(Error(operation+' failed (PowerShell exit '+code+')')));
    });
};
