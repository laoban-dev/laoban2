import {constants} from 'node:fs';
import {copyFile,lstat,mkdir,readFile,writeFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import type {ServiceDefinition} from '@laoban/service';
import {renderWinSwXml,stopTimeout,validServiceId} from './configuration';
import type {WinSwAccount} from './configuration';

export interface WinSwSettings {
    /** Trusted, administrator-controlled local directory and WinSW 2.12 binary. */
    readonly directory:string;
    readonly wrapperExecutable:string;
    readonly account?:WinSwAccount;
}
export interface Deployment {
    readonly directory:string;
    readonly executable:string;
    readonly xml:string;
    readonly definition:string;
    readonly logs:string;
}
export function deployment(settings:WinSwSettings,id:string):Deployment{
    if(!validServiceId(id))throw Error('Invalid Windows service ID');
    if(!isAbsolute(settings.directory)||!isAbsolute(settings.wrapperExecutable))throw Error('WinSW paths must be absolute');
    if(process.platform==='win32'&&![settings.directory,settings.wrapperExecutable].every(path=>/^[A-Za-z]:[\\/]/.test(path)))
        throw Error('WinSW deployment and source binary must use local drive-qualified paths');
    const directory=join(settings.directory,'service-'+id.toLowerCase());
    return {directory,executable:join(directory,'service.exe'),xml:join(directory,'service.xml'),definition:join(directory,'definition.json'),logs:join(directory,'logs')};
}
const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
async function isDirectory(path:string):Promise<boolean>{
    try{
        if(!(await lstat(path)).isDirectory())throw Error('Not an ordinary service directory: '+path);
        return true;
    }catch(e){if(missing(e))return false;throw e;}
}
async function ordinaryFile(path:string):Promise<void>{
    if(!(await lstat(path)).isFile())throw Error('Not an ordinary service file: '+path);
}
export async function readDeployment(paths:Deployment,id:string):Promise<{definition:ServiceDefinition;account:WinSwAccount}>{
    if(!await isDirectory(paths.directory))throw Error('Missing WinSW deployment for '+id);
    await Promise.all([paths.executable,paths.xml,paths.definition].map(ordinaryFile));
    const record=JSON.parse(await readFile(paths.definition,'utf8')) as {definition:ServiceDefinition;account:WinSwAccount};
    if((record.account!=='LocalService'&&record.account!=='NetworkService'&&record.account!=='LocalSystem')||
        record.definition.id.toLowerCase()!==id.toLowerCase()||
        await readFile(paths.xml,'utf8')!==renderWinSwXml(record.definition,record.account))
        throw Error('WinSW deployment does not match its recorded definition: '+id);
    return record;
}
export async function prepareDeployment(settings:WinSwSettings,paths:Deployment,definition:ServiceDefinition):Promise<void>{
    const account=settings.account??'LocalService';
    const xml=renderWinSwXml(definition,account);
    const record={definition,account};
    await mkdir(settings.directory,{recursive:true});
    // Reserve the per-service directory without replacing prior deployments.
    try{await mkdir(paths.directory);}
    catch(e){
        if((e as NodeJS.ErrnoException)?.code!=='EEXIST')throw e;
        const existing=await readDeployment(paths,definition.id);
        if(renderWinSwXml(existing.definition,existing.account)!==xml||stopTimeout(existing.definition)!==stopTimeout(definition))
            throw Error('Existing WinSW deployment differs; uninstall and archive it before installing a changed definition');
        if(!await isDirectory(paths.logs))await mkdir(paths.logs);
        return;
    }
    // Keep incomplete/ambiguous installations for diagnosis; do not overwrite
    // executable/configuration even after a client timeout.
    await mkdir(paths.logs);
    await copyFile(settings.wrapperExecutable,paths.executable,constants.COPYFILE_EXCL);
    await writeFile(paths.xml,xml,{flag:'wx'});
    await writeFile(paths.definition,JSON.stringify(record,null,2)+'\n',{flag:'wx'});
}
