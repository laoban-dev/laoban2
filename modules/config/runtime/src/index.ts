import {join} from 'node:path';
import {isDocumentObject,readLocalDocument,workspaceMarker} from 'laoban-config-discovery';
import type {LocalFileAccess} from 'laoban-config-discovery';
import {errors,value,flatMapErrorsOr,makeErrorFromException} from 'laoban-errors';
import type {ErrorsOr} from 'laoban-errors';
import {validWorkerCount} from 'laoban-scheduler';

export interface RuntimeConfig {readonly local:{readonly workers:number}}
export const defaultRuntimeConfig:RuntimeConfig=Object.freeze({local:Object.freeze({workers:1})});
export function parseRuntimeConfig(input:unknown):ErrorsOr<RuntimeConfig>{
    if(!isDocumentObject(input))return errors('Expected runtime configuration object');
    const unknown=Object.keys(input).filter(key=>key!=='local');
    if(unknown.length)return errors(...unknown.map(key=>'Unknown runtime configuration field: '+key));
    if(!Object.hasOwn(input,'local'))return value(defaultRuntimeConfig);
    if(!isDocumentObject(input.local))return errors('Expected local configuration object');
    const fields=Object.keys(input.local).filter(key=>key!=='workers');
    if(fields.length)return errors(...fields.map(key=>'Unknown local configuration field: '+key));
    if(!Object.hasOwn(input.local,'workers'))return value(defaultRuntimeConfig);
    const count=input.local.workers;
    return typeof count==='number'&&validWorkerCount(count)?value({local:{workers:count}}):errors('local.workers must be a positive safe integer');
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
