import {errors,isErrors,value,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {LocalFileAccess} from '@laoban/config-discovery';
import type {ReadDirectoryEntries} from '@laoban/filesystem';
import {selectSessionHistory} from './session-history';
import type {SessionHistoryRecord} from './session-history';
import {validObservationLogPath,validObservationSession} from './observation';
import type {Observation,ObservationSource} from './observation';
import type {SessionLogPaths} from './index';

export interface SessionLogAccess {
    readonly configFiles:LocalFileAccess;
    readonly list:ReadDirectoryEntries;
    readonly observationSource:(marker:string)=>ObservationSource;
    readonly logPaths:SessionLogPaths;
}
function assertSession(session:string){
    if(!validObservationSession(session))throw Error('Invalid session identifier');
}
function ordinaryEntries(services:SessionLogAccess){
    const inspect=services.configFiles.inspectEntry??services.configFiles.inspect;
    return async(path:string,kind:'directory'|'file')=>{
        const found=await inspect(path);
        if(found===undefined)return false;
        if(found!==kind)throw Error('Not an ordinary '+kind+': '+path);
        return true;
    };
}
/** Exact IDs win; otherwise use the same chronological order as admin sessions. */
export function resolveLogSession(records:readonly SessionHistoryRecord[],partial?:string):ErrorsOr<string>{
    if(partial!==undefined&&!/^[A-Za-z0-9_-]{1,100}$(?![\s\S])/.test(partial))return errors('Invalid session identifier or fragment');
    const exact=records.find(r=>r.session===partial);
    const latest=exact??selectSessionHistory(records,r=>partial===undefined||r.session.includes(partial),1)[0];
    return latest?value(latest.session):errors(partial===undefined?'No recorded sessions':'No session matches '+partial);
}

/** Read exactly the report paths emitted by the session writer. */
export async function sessionFailureReportPaths(services:SessionLogAccess,root:string,session:string):Promise<readonly string[]>{
    assertSession(session);
    const ordinary=ordinaryEntries(services);
    let parent=root;
    for(const part of ['.laoban','sessions',session]){
        parent=services.configFiles.paths.join(parent,part);
        if(!await ordinary(parent,'directory'))throw Error('Session directory unavailable: '+session);
    }
    const join=services.configFiles.paths.join, directory=parent, reports:string[]=[];
    const include=async(directory:string,invocation?:string)=>{
        const path=join(directory,'laoban-failure-'+session+(invocation?'-'+invocation:'')+'.md');
        if(await ordinary(path,'file'))reports.push(path);
    };
    await include(directory);
    const invocations=join(directory,'invocations');
    if(await ordinary(invocations,'directory')){
        for(const entry of [...await services.list(invocations)].sort((a,b)=>a.name.localeCompare(b.name))){
            if(entry.kind!=='directory'||!/^\d+-[A-Za-z0-9_-]+$/.test(entry.name))continue;
            const child=join(invocations,entry.name);
            if(await ordinary(child,'directory'))await include(child,entry.name);
        }
    }
    return reports;
}
export async function readFailureReports(services:SessionLogAccess,root:string,session:string):Promise<string>{
    const reports=await sessionFailureReportPaths(services,root,session);
    if(!reports.length)throw Error('No recorded failure report in session '+session);
    const markdown=await Promise.all(reports.map(async path=>new TextDecoder().decode(await services.configFiles.readBytes(path))));
    return markdown.join('\n\n---\n\n');
}

async function directLogPaths(services:SessionLogAccess,directory:string,packageName:string|undefined){
    const ordinary=ordinaryEntries(services),join=services.configFiles.paths.join;
    const owners=packageName===undefined?(await services.list(directory)).filter(e=>e.kind==='directory').map(e=>e.name):
        ['module-'+services.logPaths.readableLogComponent(packageName),'module-'+services.logPaths.portableComponent(packageName)];
    const paths:string[]=[];
    for(const owner of new Set(owners)){
        if(!validObservationLogPath('logs/'+owner+'/probe.log'))continue;
        const child=join(directory,owner);
        if(!await ordinary(child,'directory'))continue;
        for(const entry of await services.list(child)){
            const path='logs/'+owner+'/'+entry.name;
            if(entry.kind==='file'&&validObservationLogPath(path))paths.push(path);
        }
    }
    return paths;
}
/** Status is optional for direct logs: corrupt history cannot hide those logs. */
async function attributedLogPaths(services:SessionLogAccess,root:string,session:string,packageName:string,warn:(message:string)=>void){
    const paths:string[]=[];
    try{
        const status=await services.observationSource(services.configFiles.paths.join(root,'.laoban')).readStatus();
        for(const warning of status.warnings??[])warn(warning);
        if(isErrors(status))for(const error of status.errors)warn(error);
        else for(const r of status.value){
            if(r.session!==session||r.attribution?.module!==packageName)continue;
            const origin=r.reportSource??{instance:r.instance,project:r.attribution.project,module:r.attribution.module};
            const path=r.logPath??services.logPaths.legacyInstanceLogPath(origin.instance,origin.module,origin.project);
            if(validObservationLogPath(path))paths.push(path);
            else warn('Ignoring invalid observation log path');
        }
    }catch(e){warn(makeErrorFromException('Read status for log attribution',e).errors.join('; '));}
    return paths;
}

export async function sessionRecordedLogs(services:SessionLogAccess,root:string,session:string,options:{package?:string;path?:string}={},warn:(message:string)=>void=()=>{}):Promise<readonly string[]>{
    assertSession(session);
    if(options.path!==undefined&&!validObservationLogPath(options.path))throw Error('Invalid recorded log path');
    const ordinary=ordinaryEntries(services);
    let parent=root;
    for(const part of ['.laoban','sessions',session,'logs']){
        parent=services.configFiles.paths.join(parent,part);
        if(!await ordinary(parent,'directory'))return [];
    }
    const paths=options.path!==undefined?[options.path]:await directLogPaths(services,parent,options.package);
    if(options.path===undefined&&options.package!==undefined)paths.push(...await attributedLogPaths(services,root,session,options.package,warn));
    const available:string[]=[];
    for(const path of [...new Set(paths)].sort()){
        const [,owner,file]=path.split('/') as [string,string,string];
        const child=services.configFiles.paths.join(parent,owner);
        if(await ordinary(child,'directory')&&await ordinary(services.configFiles.paths.join(child,file),'file'))available.push(path);
    }
    return available;
}

/** Resolve one validated recorded log. All ancestor entries must be ordinary. */
export async function recordedLogFile(services:SessionLogAccess,root:string,session:string,path:string):Promise<string|undefined>{
    assertSession(session);
    if(!validObservationLogPath(path))throw Error('Invalid recorded log path');
    const ordinary=ordinaryEntries(services);
    let parent=root;
    for(const part of ['.laoban','sessions',session,...path.split('/').slice(0,-1)]){
        parent=services.configFiles.paths.join(parent,part);
        if(!await ordinary(parent,'directory'))return undefined;
    }
    const file=services.configFiles.paths.join(parent,path.split('/').at(-1)!);
    return await ordinary(file,'file')?file:undefined;
}

/** Same recorded/legacy log attribution used by status and session inspection. */
export function observationLogPath(r:Observation,paths:SessionLogPaths):string|undefined{
    if(r.logPath!==undefined)return r.logPath;
    if(r.attribution===undefined)return undefined;
    return paths.legacyInstanceLogPath(r.reportSource?.instance??r.instance,
        r.reportSource?r.reportSource.module:r.attribution.module,r.reportSource?.project??r.attribution.project);
}
