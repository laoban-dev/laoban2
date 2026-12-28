import {isDocumentObject,readLocalDocument} from '@laoban/config-discovery';
import type {StructuredFileFormats,LocalFileAccess} from '@laoban/config-discovery';
import {errors,value,flatMapErrorsOr,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {validWorkerCount} from '@laoban/scheduler';

import {defaultSessionRecording,defaultIncompleteSessionTimeoutMinutes,validIncompleteSessionTimeoutMinutes} from '@laoban/session';
import type {SessionRecording} from '@laoban/session';

export type WorkerSource='cpu-default'|'config'|'cli';
export interface PatchSettings {readonly directory?:string;readonly gitHistoryDepth:number;readonly scanLimit:number}
export const defaultPatchSettings:PatchSettings=Object.freeze({gitHistoryDepth:10,scanLimit:20});
export interface EnvironmentWorkerSettings {readonly directory?:string;readonly dispatch:boolean;readonly workingDirectory?:string;readonly heartbeatMs:number;readonly expiryMs:number;readonly pollMs:number}
export const defaultEnvironmentWorkerSettings:EnvironmentWorkerSettings=Object.freeze({dispatch:false,heartbeatMs:2000,expiryMs:30000,pollMs:500});
export interface SessionHistorySettings {readonly incompleteTimeoutMinutes:number}
export const defaultSessionHistorySettings:SessionHistorySettings=Object.freeze({incompleteTimeoutMinutes:defaultIncompleteSessionTimeoutMinutes});
export interface RuntimeConfig {readonly sessionHistory:SessionHistorySettings;readonly workers:EnvironmentWorkerSettings;readonly patches:PatchSettings;readonly local:{readonly workers:number};readonly session:SessionRecording;readonly workerSource:Exclude<WorkerSource,'cli'>;readonly pnpmWorkspaceConcurrency?:number;readonly nodeTestConcurrency?:number;readonly isolatedNodeTestConcurrency?:number}
export const defaultRuntimeConfig=(workers:number):RuntimeConfig=>Object.freeze({local:Object.freeze({workers}),patches:defaultPatchSettings,workers:defaultEnvironmentWorkerSettings,session:defaultSessionRecording,sessionHistory:defaultSessionHistorySettings,workerSource:'cpu-default'});
export function parseRuntimeConfig(input:unknown,defaultWorkers:number):ErrorsOr<RuntimeConfig>{
    if(!isDocumentObject(input))return errors('Expected runtime configuration object');
    const unknown=Object.keys(input).filter(key=>!['local','localWorkers','session','sessionHistory','pnpmWorkspaceConcurrency','nodeTestConcurrency','isolatedNodeTestConcurrency','patches','workers'].includes(key));
    if(unknown.length)return errors(...unknown.map(key=>'Unknown runtime configuration field: '+key));
    const local=Object.hasOwn(input,'local')?input.local:{};
    if(!isDocumentObject(local))return errors('Expected local configuration object');
    const fields=Object.keys(local).filter(key=>key!=='workers');
    if(fields.length)return errors(...fields.map(key=>'Unknown local configuration field: '+key));
    const legacy=Object.hasOwn(local,'workers'),flat=Object.hasOwn(input,'localWorkers');
    if(legacy&&flat)return errors('Choose localWorkers or legacy local.workers, not both');
    const configured=legacy||flat;
    const count=flat?input.localWorkers:legacy?local.workers:defaultWorkers;
    if(typeof count!=='number'||!validWorkerCount(count))return errors((flat?'localWorkers':'local.workers')+' must be a positive safe integer');
    const pnpm=Object.hasOwn(input,'pnpmWorkspaceConcurrency')?input.pnpmWorkspaceConcurrency:undefined;
    const node=Object.hasOwn(input,'nodeTestConcurrency')?input.nodeTestConcurrency:undefined;
    if(Object.hasOwn(input,'pnpmWorkspaceConcurrency')&&(typeof pnpm!=='number'||!validWorkerCount(pnpm)))
        return errors('pnpmWorkspaceConcurrency must be a positive safe integer');
    if(Object.hasOwn(input,'nodeTestConcurrency')&&(typeof node!=='number'||!validWorkerCount(node)))
        return errors('nodeTestConcurrency must be a positive safe integer');
    const isolated=Object.hasOwn(input,'isolatedNodeTestConcurrency')?input.isolatedNodeTestConcurrency:undefined;
    if(Object.hasOwn(input,'isolatedNodeTestConcurrency')&&(typeof isolated!=='number'||!validWorkerCount(isolated)))
        return errors('isolatedNodeTestConcurrency must be a positive safe integer');
    const patchInput=Object.hasOwn(input,'patches')?input.patches:{};
    if(!isDocumentObject(patchInput))return errors('Expected patches configuration object');
    const patchFields=Object.keys(patchInput).filter(key=>!['directory','gitHistoryDepth','scanLimit'].includes(key));
    if(patchFields.length)return errors(...patchFields.map(key=>'Unknown patches configuration field: '+key));
    const directory=patchInput.directory;
    if(Object.hasOwn(patchInput,'directory')&&(typeof directory!=='string'||!directory.trim()||directory.includes('\0')))
        return errors('patches.directory must be a non-empty path');
    const depth=Object.hasOwn(patchInput,'gitHistoryDepth')?patchInput.gitHistoryDepth:10;
    if(typeof depth!=='number'||!validWorkerCount(depth))return errors('patches.gitHistoryDepth must be a positive safe integer');
    const scanLimit=Object.hasOwn(patchInput,'scanLimit')?patchInput.scanLimit:defaultPatchSettings.scanLimit;
    if(typeof scanLimit!=='number'||!validWorkerCount(scanLimit))return errors('patches.scanLimit must be a positive safe integer');
    const patches:PatchSettings={gitHistoryDepth:depth,scanLimit,...(typeof directory==='string'?{directory}:{})};
    const w=Object.hasOwn(input,'workers')?input.workers:{};
    if(!isDocumentObject(w))return errors('Expected workers configuration object');
    const workerFields=Object.keys(w).filter(k=>!['directory','dispatch','workingDirectory','heartbeatMs','expiryMs','pollMs'].includes(k));
    if(workerFields.length)return errors(...workerFields.map(k=>'Unknown workers configuration field: '+k));
    const path=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0&&!v.includes('\0');
    if(Object.hasOwn(w,'dispatch')&&typeof w.dispatch!=='boolean')return errors('workers.dispatch must be boolean');
    if(Object.hasOwn(w,'directory')&&!path(w.directory))return errors('workers.directory must be a non-empty path');
    if(Object.hasOwn(w,'workingDirectory')&&!path(w.workingDirectory))return errors('workers.workingDirectory must be a non-empty path');
    const heartbeatMs=w.heartbeatMs??defaultEnvironmentWorkerSettings.heartbeatMs,expiryMs=w.expiryMs??defaultEnvironmentWorkerSettings.expiryMs,pollMs=w.pollMs??defaultEnvironmentWorkerSettings.pollMs;
    for(const [k,v] of Object.entries({heartbeatMs,expiryMs,pollMs}))
        if(typeof v!=='number'||!validWorkerCount(v)||v>2147483647)return errors('workers.'+k+' must be a positive timer interval');
    if(typeof heartbeatMs!=='number'||typeof expiryMs!=='number'||typeof pollMs!=='number'||expiryMs<=heartbeatMs||pollMs>=expiryMs)
        return errors('workers.expiryMs must exceed heartbeatMs and pollMs');
    for(const k of ['heartbeatMs','expiryMs','pollMs'])if(Object.hasOwn(w,k)&&w[k]==null)return errors('workers.'+k+' must be a positive timer interval');
    const workers:EnvironmentWorkerSettings={dispatch:w.dispatch===true,...(path(w.directory)?{directory:w.directory}:{}),...(path(w.workingDirectory)?{workingDirectory:w.workingDirectory}:{}),heartbeatMs,expiryMs,pollMs};
    const recording=Object.hasOwn(input,'session')?input.session:{};
    if(!isDocumentObject(recording))return errors('Expected session configuration object');
    const session={...defaultSessionRecording};
    for(const [key,setting] of Object.entries(recording)){
        if(!Object.hasOwn(session,key))return errors('Unknown session configuration field: '+key);
        if(typeof setting!=='boolean')return errors('session.'+key+' must be boolean');
        session[key as keyof SessionRecording]=setting;
    }
    const history=Object.hasOwn(input,'sessionHistory')?input.sessionHistory:{};
    if(!isDocumentObject(history))return errors('Expected sessionHistory configuration object');
    const historyFields=Object.keys(history).filter(key=>key!=='incompleteTimeoutMinutes');
    if(historyFields.length)return errors(...historyFields.map(key=>'Unknown sessionHistory configuration field: '+key));
    const incompleteTimeoutMinutes=Object.hasOwn(history,'incompleteTimeoutMinutes')?history.incompleteTimeoutMinutes:defaultSessionHistorySettings.incompleteTimeoutMinutes;
    if(!validIncompleteSessionTimeoutMinutes(incompleteTimeoutMinutes))return errors('sessionHistory.incompleteTimeoutMinutes must be a positive safe integer duration in minutes');
    return value({local:{workers:count},patches,session,sessionHistory:{incompleteTimeoutMinutes},workers,workerSource:configured?'config':'cpu-default',
        ...(typeof pnpm==='number'?{pnpmWorkspaceConcurrency:pnpm}:{}),...(typeof node==='number'?{nodeTestConcurrency:node}:{}),
        ...(typeof isolated==='number'?{isolatedNodeTestConcurrency:isolated}:{})});
}
export function parseWorkerOverride(raw:string|undefined):ErrorsOr<number|undefined>{
    if(raw===undefined)return value(undefined);
    const count=Number(raw);
    return /^\d+$/.test(raw)&&validWorkerCount(count)?value(count):errors('--workers requires a positive safe integer');
}
/** Machine-local settings: one optional file at the canonical invocation
 * workspace root, not inherited project configuration. */
export async function loadRuntimeConfig(files:LocalFileAccess,root:string,formats:StructuredFileFormats,defaultWorkers:number,explicitPath?:string):Promise<ErrorsOr<RuntimeConfig>>{
    const path=explicitPath??files.paths.join(root,'.laoban','config.yaml');
    try{
        const kind=await files.inspect(path);
        if(kind===undefined)return explicitPath?errors(path+': runtime configuration not found'):value(defaultRuntimeConfig(defaultWorkers));
        if(kind!=='file')return errors(path+': expected an ordinary file');
        return flatMapErrorsOr(await readLocalDocument(files.paths,files.readBytes,path,formats),input=>{
            const result=parseRuntimeConfig(input,defaultWorkers);
            return 'errors' in result?{...result,errors:result.errors.map(e=>path+': '+e)}:result;
        });
    }catch(error){return makeErrorFromException('Read runtime configuration '+path,error);}
}
export const effectiveWorkers=(config:RuntimeConfig,override:number|undefined):number=>override??config.local.workers;

export const selectWorkers=(config:RuntimeConfig,override:number|undefined):{readonly count:number;readonly source:WorkerSource}=>
    ({count:effectiveWorkers(config,override),source:override===undefined?config.workerSource:'cli'});
