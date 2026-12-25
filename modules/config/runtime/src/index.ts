import {join} from 'node:path';
import {isDocumentObject,readLocalDocument,workspaceMarker} from '@laoban/config-discovery';
import type {StructuredFileFormats,LocalFileAccess} from '@laoban/config-discovery';
import {errors,value,flatMapErrorsOr,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {validWorkerCount} from '@laoban/scheduler';

import {defaultSessionRecording} from '@laoban/session';
import type {SessionRecording} from '@laoban/session';

export type WorkerSource='cpu-default'|'config'|'cli';
export interface PatchSettings {readonly directory?:string;readonly gitHistoryDepth:number;readonly scanLimit:number}
export const defaultPatchSettings:PatchSettings=Object.freeze({gitHistoryDepth:10,scanLimit:20});
export interface RuntimeConfig {readonly patches:PatchSettings;readonly local:{readonly workers:number};readonly session:SessionRecording;readonly workerSource:Exclude<WorkerSource,'cli'>;readonly pnpmWorkspaceConcurrency?:number;readonly nodeTestConcurrency?:number}
export const defaultRuntimeConfig=(workers:number):RuntimeConfig=>Object.freeze({local:Object.freeze({workers}),patches:defaultPatchSettings,session:defaultSessionRecording,workerSource:'cpu-default'});
export function parseRuntimeConfig(input:unknown,defaultWorkers:number):ErrorsOr<RuntimeConfig>{
    if(!isDocumentObject(input))return errors('Expected runtime configuration object');
    const unknown=Object.keys(input).filter(key=>!['local','localWorkers','session','pnpmWorkspaceConcurrency','nodeTestConcurrency','patches'].includes(key));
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
    const recording=Object.hasOwn(input,'session')?input.session:{};
    if(!isDocumentObject(recording))return errors('Expected session configuration object');
    const session={...defaultSessionRecording};
    for(const [key,setting] of Object.entries(recording)){
        if(!Object.hasOwn(session,key))return errors('Unknown session configuration field: '+key);
        if(typeof setting!=='boolean')return errors('session.'+key+' must be boolean');
        session[key as keyof SessionRecording]=setting;
    }
    return value({local:{workers:count},patches,session,workerSource:configured?'config':'cpu-default',
        ...(typeof pnpm==='number'?{pnpmWorkspaceConcurrency:pnpm}:{}),...(typeof node==='number'?{nodeTestConcurrency:node}:{})});
}
export function parseWorkerOverride(raw:string|undefined):ErrorsOr<number|undefined>{
    if(raw===undefined)return value(undefined);
    const count=Number(raw);
    return /^\d+$/.test(raw)&&validWorkerCount(count)?value(count):errors('--workers requires a positive safe integer');
}
/** Machine-local settings: one optional file at the canonical invocation
 * workspace root, not inherited project configuration. */
export async function loadRuntimeConfig(files:LocalFileAccess,root:string,formats:StructuredFileFormats,defaultWorkers:number):Promise<ErrorsOr<RuntimeConfig>>{
    const path=join(workspaceMarker(root),'config.yaml');
    try{
        const kind=await files.inspect(path);
        if(kind===undefined)return value(defaultRuntimeConfig(defaultWorkers));
        if(kind!=='file')return errors(path+': expected an ordinary file');
        return flatMapErrorsOr(await readLocalDocument(files.readBytes,path,formats),input=>{
            const result=parseRuntimeConfig(input,defaultWorkers);
            return 'errors' in result?{...result,errors:result.errors.map(e=>path+': '+e)}:result;
        });
    }catch(error){return makeErrorFromException('Read runtime configuration '+path,error);}
}
export const effectiveWorkers=(config:RuntimeConfig,override:number|undefined):number=>override??config.local.workers;

export const selectWorkers=(config:RuntimeConfig,override:number|undefined):{readonly count:number;readonly source:WorkerSource}=>
    ({count:effectiveWorkers(config,override),source:override===undefined?config.workerSource:'cli'});
