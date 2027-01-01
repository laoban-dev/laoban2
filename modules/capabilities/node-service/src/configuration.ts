import {win32} from 'node:path';
import type {ServiceDefinition,ServiceProcess} from '@laoban/service';

export type WinSwAccount='LocalService'|'NetworkService'|'LocalSystem';
export const defaultStopTimeoutMs=300_000;
export const validServiceId=(id:string)=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id);

export function sameWindowsPath(a:string,b:string):boolean{
    return win32.normalize(a).toLowerCase()===win32.normalize(b).toLowerCase();
}

function literal(value:string):string{
    // WinSW expands %NAME% even inside XML text. Reject rather than silently
    // change a caller's literal path/argument. Reject XML-invalid controls too.
    if(typeof value!=='string'||/[%\u0000-\u001f\uFFFE\uFFFF]/u.test(value)||/[\uD800-\uDFFF]/u.test(value))
        throw Error('WinSW values must be literal XML text without percent signs or control characters');
    return value;
}
function xml(value:string):string{
    return literal(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
        .replace(/"/g,'&quot;').replace(/'/g,'&apos;');
}
const element=(name:string,value:string)=>'  <'+name+'>'+xml(value)+'</'+name+'>';

/** Quote each argument using the Windows CreateProcess/C runtime convention.
 * Never interpret arguments as cmd.exe or PowerShell source. */
export const windowsArguments=(args:readonly string[]):string=>args.map(arg=>
    '"'+literal(arg).replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"').join(' ');

const fullPath=(path:string)=>/^[A-Za-z]:[\\/]/.test(literal(path))||/^\\\\[^\\]+\\[^\\]+/.test(path);
function validateProcess(process:ServiceProcess):void{
    if(!fullPath(process.executable)||!process.executable.toLowerCase().endsWith('.exe')||!fullPath(process.workingDirectory))
        throw Error('WinSW requires an absolute Windows .exe and working directory');
    if(!Array.isArray(process.args))throw Error('WinSW process arguments must be an array');
    process.args.forEach(literal);
}
const positiveMilliseconds=(value:number)=>Number.isSafeInteger(value)&&value>0&&value<=2_147_483_647;
export function stopTimeout(definition:ServiceDefinition):number{
    const timeout=definition.stopTimeoutMs??defaultStopTimeoutMs;
    if(!positiveMilliseconds(timeout))throw Error('Invalid service stop timeout');
    return timeout;
}

function validateDefinition(definition:ServiceDefinition,account:WinSwAccount):void{
    if(!validServiceId(definition.id))throw Error('Invalid Windows service ID');
    if(!literal(definition.displayName).trim())throw Error('Missing service display name');
    if(definition.startup!=='automatic'&&definition.startup!=='manual')throw Error('Invalid service startup mode');
    if(account!=='LocalService'&&account!=='NetworkService'&&account!=='LocalSystem')throw Error('Unsupported WinSW service account');
}
function validatedStop(definition:ServiceDefinition):ServiceProcess{
    validateProcess(definition.process);
    const stop=definition.gracefulStop;
    if(!stop)throw Error('WinSW requires a graceful stop command; refusing a force-kill fallback');
    validateProcess(stop);
    if(!stop.args.length)throw Error('WinSW requires at least one graceful stop argument');
    if(!sameWindowsPath(stop.workingDirectory,definition.process.workingDirectory))
        throw Error('WinSW uses the same working directory for start and stop');
    return stop;
}
function validateRestart(definition:ServiceDefinition):void{
    const restart=definition.restartOnFailure;
    if(restart&&(!Number.isSafeInteger(restart.delayMs)||restart.delayMs<0||restart.delayMs>2_147_483_647||restart.delayMs%1000!==0))
        throw Error('WinSW recovery delay must be a nonnegative whole number of seconds');
}
export function renderWinSwXml(definition:ServiceDefinition,account:WinSwAccount='LocalService'):string{
    validateDefinition(definition,account);
    const stop=validatedStop(definition);
    stopTimeout(definition);
    validateRestart(definition);
    const restart=definition.restartOnFailure;
    return [
        '<?xml version="1.0" encoding="UTF-8"?>','<service>',
        element('id',definition.id),element('name',definition.displayName),
        element('description',definition.displayName),
        element('executable',definition.process.executable),element('startarguments',windowsArguments(definition.process.args)),
        element('workingdirectory',definition.process.workingDirectory),
        element('stopexecutable',stop.executable),element('stoparguments',windowsArguments(stop.args)),
        element('startmode',definition.startup==='automatic'?'Automatic':'Manual'),
        '  <serviceaccount>',...(account==='LocalSystem'?[]:['    <domain>NT AUTHORITY</domain>']),'    <user>'+account+'</user>','  </serviceaccount>',
        '  <logpath>%BASE%\\logs</logpath>','  <log mode="append"/>',
        ...(restart?['  <onfailure action="restart" delay="'+restart.delayMs/1000+' sec"/>']:[]),
        '</service>',''
    ].join('\n');
}
