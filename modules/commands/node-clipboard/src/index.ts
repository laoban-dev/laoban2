import {spawn} from 'node:child_process';

import type {ClipboardWriter} from '@laoban/command-support';
export interface ClipboardCommand {readonly command:string;readonly args:readonly string[]}
type RunClipboardCommand=(command:ClipboardCommand,text:string)=>Promise<void>;

/** No shell and no log content in the command line. Windows PowerShell
 * explicitly decodes redirected input as UTF-8, including non-ASCII logs. */
export function localClipboardCommand(platform:string,env:NodeJS.ProcessEnv):ClipboardCommand{
    if(platform==='win32')return {command:'powershell.exe',args:['-NoProfile','-NonInteractive','-Command',
        "$ErrorActionPreference = 'Stop'; [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); Set-Clipboard -Value ([Console]::In.ReadToEnd())"]};
    if(platform==='darwin')return {command:'pbcopy',args:[]};
    if(platform==='linux'){
        if(env.WAYLAND_DISPLAY)return {command:'wl-copy',args:['--type','text/plain;charset=utf-8']};
        if(env.DISPLAY)return {command:'xclip',args:['-selection','clipboard','-in']};
        throw Error('No desktop clipboard available (neither WAYLAND_DISPLAY nor DISPLAY is set)');
    }
    throw Error('Clipboard is not supported on platform '+platform);
}

/** Wait for the helper to accept its input and exit successfully. Do not keep
 * pipes open to clipboard-owner daemons such as xclip and wl-copy. */
export const runClipboardCommand:RunClipboardCommand=({command,args},text)=>new Promise<void>((resolve,reject)=>{
    const child=spawn(command,[...args],{shell:false,windowsHide:true,stdio:['pipe','ignore','ignore']});
    child.on('error',reject);
    child.stdin.on('error',reject);
    child.on('close',(code,signal)=>{
        if(code===0)resolve();
        else reject(Error(command+' exited with '+(signal?'signal '+signal:'code '+code)));
    });
    child.stdin.end(text,'utf8');
});

export function createLocalClipboard(platform:string,env:NodeJS.ProcessEnv,run:RunClipboardCommand=runClipboardCommand):ClipboardWriter{
    return async text=>{
        const command=localClipboardCommand(platform,env);
        await run(command,text);
    };
}
export const copyLocalClipboard:ClipboardWriter=text=>createLocalClipboard(process.platform,process.env)(text);
