import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject} from '@laoban/config-discovery';
import {errors,value,isErrors,flatMapErrorsOr,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {validWorkerCount} from '@laoban/scheduler';
import {defaultSessionRecording,defaultIncompleteSessionTimeoutMinutes,validIncompleteSessionTimeoutMinutes} from '@laoban/session';
import type {SessionRecording} from '@laoban/session';
import {combineValidators} from '@laoban/validate';
import type {Validator} from '@laoban/validate';

export type WorkerSource='cpu-default'|'config'|'cli';
export interface PatchSettings {readonly directory?:string;readonly gitHistoryDepth:number;readonly scanLimit:number}
export const defaultPatchSettings:PatchSettings=Object.freeze({gitHistoryDepth:10,scanLimit:20});
export interface EnvironmentWorkerSettings {readonly directory?:string;readonly dispatch:boolean;readonly workingDirectory?:string;readonly heartbeatMs:number;readonly expiryMs:number;readonly pollMs:number}
export const defaultEnvironmentWorkerSettings:EnvironmentWorkerSettings=Object.freeze({dispatch:false,heartbeatMs:2000,expiryMs:30000,pollMs:500});
export interface SessionHistorySettings {readonly incompleteTimeoutMinutes:number}
export const defaultSessionHistorySettings:SessionHistorySettings=Object.freeze({incompleteTimeoutMinutes:defaultIncompleteSessionTimeoutMinutes});
export interface ServeSettings {readonly port:number}
export const defaultServeSettings:ServeSettings=Object.freeze({port:8090});
export const validServePort=(port:unknown):port is number=>typeof port==='number'&&Number.isInteger(port)&&port>=1&&port<=65535;
export interface RuntimeConfig {readonly serve:ServeSettings;readonly sessionHistory:SessionHistorySettings;readonly workers:EnvironmentWorkerSettings;readonly patches:PatchSettings;readonly local:{readonly workers:number};readonly session:SessionRecording;readonly workerSource:Exclude<WorkerSource,'cli'>;readonly pnpmWorkspaceConcurrency?:number;readonly nodeTestConcurrency?:number;readonly isolatedNodeTestConcurrency?:number}
export const defaultRuntimeConfig=(workers:number):RuntimeConfig=>Object.freeze({local:Object.freeze({workers}),patches:defaultPatchSettings,workers:defaultEnvironmentWorkerSettings,session:defaultSessionRecording,sessionHistory:defaultSessionHistorySettings,serve:defaultServeSettings,workerSource:'cpu-default'});

const concurrencyFields=['pnpmWorkspaceConcurrency','nodeTestConcurrency','isolatedNodeTestConcurrency'] as const;
const runtimeFields=['local','localWorkers','session','sessionHistory','patches','workers','serve',...concurrencyFields];
const ownOr=(doc:DocumentObject,key:string,fallback:unknown):unknown=>Object.hasOwn(doc,key)?doc[key]:fallback;
const positiveCount=(v:unknown):v is number=>typeof v==='number'&&validWorkerCount(v);
const path=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0&&!v.includes('\0');

function checkedObject(input:unknown,name:string,fields?:readonly string[]):ErrorsOr<DocumentObject>{
    if(!isDocumentObject(input))return errors('Expected '+name+' configuration object');
    const unknown=fields===undefined?[]:Object.keys(input).filter(key=>!fields.includes(key));
    return unknown.length?errors(...unknown.map(key=>'Unknown '+name+' configuration field: '+key)):value(input);
}
const section=(input:DocumentObject,name:string,fields?:readonly string[])=>
    checkedObject(ownOr(input,name,{}),name,fields);

type LocalSettings=Pick<RuntimeConfig,'local'|'workerSource'>;
function localSettings(input:DocumentObject,defaultWorkers:number):ErrorsOr<LocalSettings>{
    return flatMapErrorsOr(section(input,'local',['workers']),local=>{
        const legacy=Object.hasOwn(local,'workers'),flat=Object.hasOwn(input,'localWorkers');
        if(legacy&&flat)return errors('Choose localWorkers or legacy local.workers, not both');
        const count=flat?input.localWorkers:ownOr(local,'workers',defaultWorkers);
        return positiveCount(count)?value({local:{workers:count},workerSource:legacy||flat?'config':'cpu-default'}):
            errors((flat?'localWorkers':'local.workers')+' must be a positive safe integer');
    });
}

type ConcurrencySettings=Pick<RuntimeConfig,typeof concurrencyFields[number]>;
function concurrencySettings(input:DocumentObject):ErrorsOr<ConcurrencySettings>{
    const settings:Partial<Record<typeof concurrencyFields[number],number>>={};
    for(const key of concurrencyFields){
        if(!Object.hasOwn(input,key))continue;
        const count=input[key];
        if(!positiveCount(count))return errors(key+' must be a positive safe integer');
        settings[key]=count;
    }
    return value(settings);
}

function patchSettings(input:DocumentObject):ErrorsOr<PatchSettings>{
    return flatMapErrorsOr(section(input,'patches',['directory','gitHistoryDepth','scanLimit']),doc=>{
        const directory=doc.directory;
        if(Object.hasOwn(doc,'directory')&&!path(directory))return errors('patches.directory must be a non-empty path');
        const gitHistoryDepth=ownOr(doc,'gitHistoryDepth',defaultPatchSettings.gitHistoryDepth);
        if(!positiveCount(gitHistoryDepth))return errors('patches.gitHistoryDepth must be a positive safe integer');
        const scanLimit=ownOr(doc,'scanLimit',defaultPatchSettings.scanLimit);
        if(!positiveCount(scanLimit))return errors('patches.scanLimit must be a positive safe integer');
        return value({gitHistoryDepth,scanLimit,...(typeof directory==='string'?{directory}:{})});
    });
}

const optionalField=(key:string,valid:(v:unknown)=>boolean,message:string):Validator<DocumentObject>=>
    ()=>doc=>!Object.hasOwn(doc,key)||valid(doc[key])?[]:[message];
const workerFieldRules=combineValidators(
    optionalField('dispatch',v=>typeof v==='boolean','workers.dispatch must be boolean'),
    optionalField('directory',path,'workers.directory must be a non-empty path'),
    optionalField('workingDirectory',path,'workers.workingDirectory must be a non-empty path')
)('workers');
const timerFields=['heartbeatMs','expiryMs','pollMs'] as const;
type WorkerTimers=Pick<EnvironmentWorkerSettings,typeof timerFields[number]>;
const invalidInterval=(key:string)=>errors('workers.'+key+' must be a positive timer interval');
function workerTimers(doc:DocumentObject):ErrorsOr<WorkerTimers>{
    const timers={heartbeatMs:defaultEnvironmentWorkerSettings.heartbeatMs,expiryMs:defaultEnvironmentWorkerSettings.expiryMs,pollMs:defaultEnvironmentWorkerSettings.pollMs};
    for(const key of timerFields){
        const interval=doc[key]??timers[key];
        if(!positiveCount(interval)||interval>2147483647)return invalidInterval(key);
        timers[key]=interval;
    }
    if(timers.expiryMs<=timers.heartbeatMs||timers.pollMs>=timers.expiryMs)
        return errors('workers.expiryMs must exceed heartbeatMs and pollMs');
    // Preserve the existing precedence: effective interval bounds and ordering
    // are checked before rejecting explicitly null/undefined timer settings.
    const absent=timerFields.find(key=>Object.hasOwn(doc,key)&&doc[key]==null);
    return absent===undefined?value(timers):invalidInterval(absent);
}

function workerSettings(input:DocumentObject):ErrorsOr<EnvironmentWorkerSettings>{
    return flatMapErrorsOr(section(input,'workers',['directory','dispatch','workingDirectory',...timerFields]),doc=>{
        const first=workerFieldRules(doc)[0];
        if(first!==undefined)return errors(first);
        return mapErrorsOr(workerTimers(doc),timers=>({dispatch:doc.dispatch===true,
            ...(path(doc.directory)?{directory:doc.directory}:{}),
            ...(path(doc.workingDirectory)?{workingDirectory:doc.workingDirectory}:{}),...timers}));
    });
}

function sessionSettings(doc:DocumentObject):ErrorsOr<SessionRecording>{
    const session={...defaultSessionRecording};
    for(const [key,setting] of Object.entries(doc)){
        if(!Object.hasOwn(session,key))return errors('Unknown session configuration field: '+key);
        if(typeof setting!=='boolean')return errors('session.'+key+' must be boolean');
        session[key as keyof SessionRecording]=setting;
    }
    return value(session);
}

function historySettings(doc:DocumentObject):ErrorsOr<SessionHistorySettings>{
    const incompleteTimeoutMinutes=ownOr(doc,'incompleteTimeoutMinutes',defaultSessionHistorySettings.incompleteTimeoutMinutes);
    return validIncompleteSessionTimeoutMinutes(incompleteTimeoutMinutes)?value({incompleteTimeoutMinutes}):
        errors('sessionHistory.incompleteTimeoutMinutes must be a positive safe integer duration in minutes');
}

function serveSettings(doc:DocumentObject):ErrorsOr<ServeSettings>{
    const port=ownOr(doc,'port',defaultServeSettings.port);
    return validServePort(port)?value({port}):errors('serve.port must be an integer from 1 to 65535');
}

/** Each section owns its validation and defaults. Keep the original
 * first-failing section order (unknown keys within a section remain grouped). */
export function parseRuntimeConfig(input:unknown,defaultWorkers:number):ErrorsOr<RuntimeConfig>{
    const document=checkedObject(input,'runtime',runtimeFields);
    if(isErrors(document))return document;
    const doc=document.value;
    const local=localSettings(doc,defaultWorkers);
    if(isErrors(local))return local;
    const concurrency=concurrencySettings(doc);
    if(isErrors(concurrency))return concurrency;
    const patches=patchSettings(doc);
    if(isErrors(patches))return patches;
    const workers=workerSettings(doc);
    if(isErrors(workers))return workers;
    const session=flatMapErrorsOr(section(doc,'session'),sessionSettings);
    if(isErrors(session))return session;
    const sessionHistory=flatMapErrorsOr(section(doc,'sessionHistory',['incompleteTimeoutMinutes']),historySettings);
    if(isErrors(sessionHistory))return sessionHistory;
    const serve=flatMapErrorsOr(section(doc,'serve',['port']),serveSettings);
    if(isErrors(serve))return serve;
    return value({serve:serve.value,local:local.value.local,patches:patches.value,session:session.value,sessionHistory:sessionHistory.value,
        workers:workers.value,workerSource:local.value.workerSource,...concurrency.value});
}
