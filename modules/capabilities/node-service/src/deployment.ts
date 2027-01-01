import {constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {copyFile,lstat,mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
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
interface RecordedDeployment {definition:ServiceDefinition;account:WinSwAccount;legacyXml:boolean}
export async function readDeployment(paths:Deployment,id:string,allowMissingDescription=false):Promise<RecordedDeployment>{
    if(!await isDirectory(paths.directory))throw Error('Missing WinSW deployment for '+id);
    await Promise.all([paths.executable,paths.xml,paths.definition].map(ordinaryFile));
    const record=JSON.parse(await readFile(paths.definition,'utf8')) as {definition:ServiceDefinition;account:WinSwAccount};
    if((record.account!=='LocalService'&&record.account!=='NetworkService'&&record.account!=='LocalSystem')||
        record.definition.id.toLowerCase()!==id.toLowerCase())throw Error('WinSW deployment does not match its recorded definition: '+id);
    const actual=await readFile(paths.xml,'utf8'),expected=renderWinSwXml(record.definition,record.account);
    // Only the exact previously generated document is eligible for repair.
    const legacyXml=allowMissingDescription&&actual===expected.replace(/^  <description>.*<\/description>\n/m,'');
    if(actual!==expected&&!legacyXml)throw Error('WinSW deployment does not match its recorded definition: '+id);
    return {...record,legacyXml};
}
async function repairDescription(path:string,xml:string):Promise<void>{
    const temp=path+'.'+randomUUID()+'.tmp';
    await writeFile(temp,xml,{flag:'wx'});
    try{await rename(temp,path);}
    finally{await rm(temp,{force:true});}
}
/** The caller has confirmed that the owned SCM service is stopped. */
export async function readStoppedDeployment(paths:Deployment,id:string):Promise<RecordedDeployment>{
    const record=await readDeployment(paths,id,true);
    if(record.legacyXml)await repairDescription(paths.xml,renderWinSwXml(record.definition,record.account));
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
        // install calls this only after confirming the service is absent.
        const existing=await readDeployment(paths,definition.id,true);
        if(renderWinSwXml(existing.definition,existing.account)!==xml||stopTimeout(existing.definition)!==stopTimeout(definition))
            throw Error('Existing WinSW deployment differs; uninstall and archive it before installing a changed definition');
        if(existing.legacyXml)await repairDescription(paths.xml,xml);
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
