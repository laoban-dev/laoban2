import {errors,isErrors,value,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {findWorkspaceRoot} from '@laoban/config-discovery';
import {readSessionHistory,selectSessionHistory,validObservationLogPath} from '@laoban/session';
import type {SessionHistoryRecord} from '@laoban/session';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import type {HistoryCommandServices} from './index';

export type {ClipboardWriter} from '@laoban/command-support';
export interface LogOptions {directory?:string;package?:string;session?:string;failure?:boolean;path?:string}

/** Exact IDs win; otherwise use the same chronological order as admin sessions. */
export function resolveLogSession(records:readonly SessionHistoryRecord[],partial?:string):ErrorsOr<string>{
    if(partial!==undefined&&!/^[A-Za-z0-9_-]{1,100}$(?![\s\S])/.test(partial))return errors('Invalid session identifier or fragment');
    const exact=records.find(r=>r.session===partial);
    const latest=exact??selectSessionHistory(records,r=>partial===undefined||r.session.includes(partial),1)[0];
    return latest?value(latest.session):errors(partial===undefined?'No recorded sessions':'No session matches '+partial);
}

/** Read exactly the report paths emitted by the session writer. */
async function readFailureReports(services:HistoryCommandServices,root:string,session:string,
                                  ordinary:(path:string,kind:'directory'|'file')=>Promise<boolean>):Promise<string>{
    let parent=root;
    for(const part of ['.laoban','sessions',session]){
        parent=services.configFiles.paths.join(parent,part);
        if(!await ordinary(parent,'directory'))throw Error('Session directory unavailable: '+session);
    }
    const join=services.configFiles.paths.join;
    const directory=parent;
    const reports:string[]=[];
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
    if(!reports.length)throw Error('No recorded failure report in session '+session);
    const markdown=await Promise.all(reports.map(async path=>new TextDecoder().decode(await services.configFiles.readBytes(path))));
    return markdown.join('\n\n---\n\n');
}

export {failureLogHints} from '@laoban/command-support';

/** Replay only ordinary recorded log files, never follow linked history paths.
 * A report may refer to a shared workspace log instead of a module log. */
export async function inspectLogs(context:ExecutionContext,services:HistoryCommandServices,options:LogOptions,positional?:string):Promise<void>{
    const report=<T>(x:ErrorsOr<T>)=>reportOutcome(x,services.error);
    if(positional!==undefined&&options.session!==undefined)report(errors('Choose a positional session or --session'));
    if(options.failure&&options.package!==undefined)report(errors('--failure cannot be combined with --package; the report describes the whole invocation'));
    if(options.path!==undefined){
        if(options.failure||options.package!==undefined)report(errors('--path cannot be combined with --failure or --package'));
        if(!validObservationLogPath(options.path))report(errors('Invalid recorded log path; copy the Session log path from the failure report'));
        if(options.session===undefined&&positional===undefined)report(errors('--path requires a session selector'));
    }
    if(options.package!==undefined&&!options.package.trim())report(errors('Package name must not be empty'));
    const root=report(await findWorkspaceRoot(services.configFiles,options.directory??services.cwd()));
    const inspect=services.configFiles.inspectEntry??services.configFiles.inspect;
    const records=report(await readSessionHistory({paths:services.configFiles.paths,inspect,readBytes:services.configFiles.readBytes,list:services.list},root));
    const session=report(resolveLogSession(records,options.session??positional));
    const paths=new Set<string>();
    const directory=services.configFiles.paths.join(root,'.laoban','sessions',session);
    const ordinary=async(path:string,kind:'directory'|'file')=>{
        const found=await inspect(path);
        if(found===undefined)return false;
        if(found!==kind)throw Error('Not an ordinary '+kind+': '+path);
        return true;
    };
    const warn=(message:string)=>services.error('Warning: '+message+'\n');
    // Validate every directory before descending, including when using an
    // explicit observation path rather than enumerating the session.
    try{
        if(options.failure){
            context.output(await readFailureReports(services,root,session,ordinary));
            return;
        }
        let parent=root;
        for(const part of ['.laoban','sessions',session,'logs']){
            parent=services.configFiles.paths.join(parent,part);
            if(!await ordinary(parent,'directory'))break;
            if(part!=='logs')continue;
            if(options.path!==undefined){paths.add(options.path);continue;}
            const owners=options.package===undefined?(await services.list(parent)).filter(e=>e.kind==='directory').map(e=>e.name):
                ['module-'+services.logPaths.readableLogComponent(options.package),'module-'+services.logPaths.portableComponent(options.package)];
            for(const owner of new Set(owners)){
                if(!validObservationLogPath('logs/'+owner+'/probe.log'))continue;
                const child=services.configFiles.paths.join(parent,owner);
                if(!await ordinary(child,'directory'))continue;
                for(const entry of await services.list(child)){
                    const path='logs/'+owner+'/'+entry.name;
                    if(entry.kind==='file'&&validObservationLogPath(path))paths.add(path);
                }
            }
            if(options.package!==undefined){
                // Status is optional for direct logs, and a corrupt history
                // should not make those logs inaccessible.
                try{
                    const status=await services.observationSource(services.configFiles.paths.join(root,'.laoban')).readStatus();
                    for(const warning of status.warnings??[])warn(warning);
                    if(isErrors(status))for(const error of status.errors)warn(error);
                    else for(const r of status.value){
                        if(r.session!==session||r.attribution?.module!==options.package)continue;
                        const origin=r.reportSource??{instance:r.instance,project:r.attribution.project,module:r.attribution.module};
                        const path=r.logPath??services.logPaths.legacyInstanceLogPath(origin.instance,origin.module,origin.project);
                        if(validObservationLogPath(path))paths.add(path);
                        else warn('Ignoring invalid observation log path');
                    }
                }catch(e){warn(makeErrorFromException('Read status for log attribution',e).errors.join('; '));}
            }
        }
        const available:string[]=[];
        for(const path of [...paths].sort()){
            const [,owner,file]=path.split('/') as [string,string,string];
            if(await ordinary(services.configFiles.paths.join(directory,'logs',owner),'directory')&&await ordinary(services.configFiles.paths.join(directory,'logs',owner,file),'file'))available.push(path);
        }
        if(!available.length)throw Error('No recorded logs in session '+session+(options.path!==undefined?' at '+options.path:options.package===undefined?'':' for package '+options.package));
        context.output('Session: '+session+'\n');
        for(const path of available){
            const data=new TextDecoder().decode(await services.configFiles.readBytes(services.configFiles.paths.join(directory,...path.split('/'))));
            context.output('--- '+path+' ---\n'+data+(data.endsWith('\n')?'':'\n'));
        }
    }catch(e){report(makeErrorFromException('Read logs',e));}
}
