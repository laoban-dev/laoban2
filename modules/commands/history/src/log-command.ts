import {join} from 'node:path';
import {errors,isErrors,value,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {findWorkspaceRoot} from '@laoban/config-discovery';
import {legacyInstanceLogPath,portableComponent,readableLogComponent,readSessionHistory,selectSessionHistory,validObservationLogPath,validObservationSession} from '@laoban/session';
import type {SessionHistoryRecord} from '@laoban/session';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import type {HistoryCommandServices} from './index';

export interface LogOptions {directory?:string;package?:string;session?:string}

/** Exact IDs win; otherwise use the same chronological order as admin sessions. */
export function resolveLogSession(records:readonly SessionHistoryRecord[],partial?:string):ErrorsOr<string>{
    if(partial!==undefined&&!/^[A-Za-z0-9_-]{1,100}$(?![\s\S])/.test(partial))return errors('Invalid session identifier or fragment');
    const exact=records.find(r=>r.session===partial);
    const latest=exact??selectSessionHistory(records,r=>partial===undefined||r.session.includes(partial),1)[0];
    return latest?value(latest.session):errors(partial===undefined?'No recorded sessions':'No session matches '+partial);
}

/** Diagnostic commands are safe to copy into a shell; unusual package names
 * still have the whole-session fallback. Always pin the failing session. */
export function failureLogHints(session:string,packages:Iterable<string>,evidenceOnly=false):string{
    const suffix=validObservationSession(session)?' --session '+session:'';
    const names=[...new Set(packages)].filter(p=>/^[A-Za-z0-9@][A-Za-z0-9@._/-]*$(?![\s\S])/.test(p)).sort();
    return (evidenceOnly?'Recording failed.':'Your task failed.')+' To see the logs run:\n'+
        [...names.map(p=>'   laoban log -p '+p+suffix),'   laoban log'+suffix].join('\n');
}

/** Replay only ordinary recorded log files, never follow linked history paths.
 * A report may refer to a shared workspace log instead of a module log. */
export async function inspectLogs(context:ExecutionContext,services:HistoryCommandServices,options:LogOptions,positional?:string):Promise<void>{
    const report=<T>(x:ErrorsOr<T>)=>reportOutcome(x,services.error);
    if(positional!==undefined&&options.session!==undefined)report(errors('Choose a positional session or --session'));
    if(options.package!==undefined&&!options.package.trim())report(errors('Package name must not be empty'));
    const root=report(await findWorkspaceRoot(services.configFiles,options.directory??services.cwd()));
    const inspect=services.configFiles.inspectEntry??services.configFiles.inspect;
    const records=report(await readSessionHistory({inspect,readBytes:services.configFiles.readBytes,list:services.list},root));
    const session=report(resolveLogSession(records,options.session??positional));
    const paths=new Set<string>();
    const directory=join(root,'.laoban','sessions',session);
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
        let parent=root;
        for(const part of ['.laoban','sessions',session,'logs']){
            parent=join(parent,part);
            if(!await ordinary(parent,'directory'))break;
            if(part!=='logs')continue;
            const owners=options.package===undefined?(await services.list(parent)).filter(e=>e.kind==='directory').map(e=>e.name):
                ['module-'+readableLogComponent(options.package),'module-'+portableComponent(options.package)];
            for(const owner of new Set(owners)){
                if(!validObservationLogPath('logs/'+owner+'/probe.log'))continue;
                const child=join(parent,owner);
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
                    const status=await services.observationSource(join(root,'.laoban')).readStatus();
                    for(const warning of status.warnings??[])warn(warning);
                    if(isErrors(status))for(const error of status.errors)warn(error);
                    else for(const r of status.value){
                        if(r.session!==session||r.attribution?.module!==options.package)continue;
                        const origin=r.reportSource??{instance:r.instance,project:r.attribution.project,module:r.attribution.module};
                        const path=r.logPath??legacyInstanceLogPath(origin.instance,origin.module,origin.project);
                        if(validObservationLogPath(path))paths.add(path);
                        else warn('Ignoring invalid observation log path');
                    }
                }catch(e){warn(makeErrorFromException('Read status for log attribution',e).errors.join('; '));}
            }
        }
        const available:string[]=[];
        for(const path of [...paths].sort()){
            const [,owner,file]=path.split('/') as [string,string,string];
            if(await ordinary(join(directory,'logs',owner),'directory')&&await ordinary(join(directory,'logs',owner,file),'file'))available.push(path);
        }
        if(!available.length)throw Error('No recorded logs in session '+session+(options.package===undefined?'':' for package '+options.package));
        context.output('Session: '+session+'\n');
        for(const path of available){
            const data=new TextDecoder().decode(await services.configFiles.readBytes(join(directory,...path.split('/'))));
            context.output('--- '+path+' ---\n'+data+(data.endsWith('\n')?'':'\n'));
        }
    }catch(e){report(makeErrorFromException('Read logs',e));}
}
