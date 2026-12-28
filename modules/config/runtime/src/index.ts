import {readLocalDocument} from '@laoban/config-discovery';
import type {StructuredFileFormats,LocalFileAccess} from '@laoban/config-discovery';
import {errors,value,flatMapErrorsOr,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {validWorkerCount} from '@laoban/scheduler';
import {defaultRuntimeConfig,parseRuntimeConfig} from './settings';
import type {RuntimeConfig,WorkerSource} from './settings';

export * from './settings';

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
