import {availableParallelism} from 'node:os';
import {join} from 'node:path';
import {isDocumentObject,readLocalDocument,workspaceMarker} from '@laoban/config-discovery';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {errors,value,flatMapErrorsOr,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {validWorkerCount} from '@laoban/scheduler';

import {defaultSessionRecording} from '@laoban/session';
import type {SessionRecording} from '@laoban/session';

export type WorkerSource='cpu-default'|'config'|'cli';
export interface RuntimeConfig {readonly local:{readonly workers:number};readonly session:SessionRecording;readonly workerSource:Exclude<WorkerSource,'cli'>}
export const defaultRuntimeConfig:RuntimeConfig=Object.freeze({local:Object.freeze({workers:availableParallelism()}),session:defaultSessionRecording,workerSource:'cpu-default'});
export function parseRuntimeConfig(input:unknown):ErrorsOr<RuntimeConfig>{
    if(!isDocumentObject(input))return errors('Expected runtime configuration object');
    const unknown=Object.keys(input).filter(key=>key!=='local'&&key!=='session');
    if(unknown.length)return errors(...unknown.map(key=>'Unknown runtime configuration field: '+key));
    const local=Object.hasOwn(input,'local')?input.local:{};
    if(!isDocumentObject(local))return errors('Expected local configuration object');
    const fields=Object.keys(local).filter(key=>key!=='workers');
    if(fields.length)return errors(...fields.map(key=>'Unknown local configuration field: '+key));
    const configured=Object.hasOwn(local,'workers');
    const count=configured?local.workers:defaultRuntimeConfig.local.workers;
    if(typeof count!=='number'||!validWorkerCount(count))return errors('local.workers must be a positive safe integer');
    const recording=Object.hasOwn(input,'session')?input.session:{};
    if(!isDocumentObject(recording))return errors('Expected session configuration object');
    const session={...defaultSessionRecording};
    for(const [key,setting] of Object.entries(recording)){
        if(!Object.hasOwn(session,key))return errors('Unknown session configuration field: '+key);
        if(typeof setting!=='boolean')return errors('session.'+key+' must be boolean');
        session[key as keyof SessionRecording]=setting;
    }
    return value({local:{workers:count},session,workerSource:configured?'config':'cpu-default'});
}
export function parseWorkerOverride(raw:string|undefined):ErrorsOr<number|undefined>{
    if(raw===undefined)return value(undefined);
    const count=Number(raw);
    return /^\d+$/.test(raw)&&validWorkerCount(count)?value(count):errors('--workers requires a positive safe integer');
}
/** Machine-local settings: one optional file at the canonical invocation
 * workspace root, not part of inherited project knowledge or templates. */
export async function loadRuntimeConfig(files:LocalFileAccess,root:string):Promise<ErrorsOr<RuntimeConfig>>{
    const path=join(workspaceMarker(root),'config.yaml');
    try{
        const kind=await files.inspect(path);
        if(kind===undefined)return value(defaultRuntimeConfig);
        if(kind!=='file')return errors(path+': expected an ordinary file');
        return flatMapErrorsOr(await readLocalDocument(files.readBytes,path),input=>{
            const result=parseRuntimeConfig(input);
            return 'errors' in result?{...result,errors:result.errors.map(e=>path+': '+e)}:result;
        });
    }catch(error){return makeErrorFromException('Read runtime configuration '+path,error);}
}
export const effectiveWorkers=(config:RuntimeConfig,override:number|undefined):number=>override??config.local.workers;

export const selectWorkers=(config:RuntimeConfig,override:number|undefined):{readonly count:number;readonly source:WorkerSource}=>
    ({count:effectiveWorkers(config,override),source:override===undefined?config.workerSource:'cli'});
