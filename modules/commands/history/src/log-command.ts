import {errors,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {findWorkspaceRoot} from '@laoban/config-discovery';
import {resolveLogSession,sessionRecordedLogs,readFailureReports,validObservationLogPath} from '@laoban/session';
export {resolveLogSession} from '@laoban/session';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import type {HistoryCommandServices} from './index';

export type {ClipboardWriter} from '@laoban/command-support';
export interface LogOptions {directory?:string;package?:string;session?:string;failure?:boolean;path?:string}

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
    const records=report(await services.sessionData.history(root));
    const session=report(resolveLogSession(records,options.session??positional));
    const warn=(message:string)=>services.error('Warning: '+message+'\n');
    try{
        if(options.failure){
            context.output(await readFailureReports(services,root,session));
            return;
        }
        const available=await sessionRecordedLogs(services,root,session,options,warn);
        if(!available.length)throw Error('No recorded logs in session '+session+(options.path!==undefined?' at '+options.path:options.package===undefined?'':' for package '+options.package));
        context.output('Session: '+session+'\n');
        for(const path of available){
            const file=services.configFiles.paths.join(root,'.laoban','sessions',session,...path.split('/'));
            const data=new TextDecoder().decode(await services.configFiles.readBytes(file));
            context.output('--- '+path+' ---\n'+data+(data.endsWith('\n')?'':'\n'));
        }
    }catch(e){report(makeErrorFromException('Read logs',e));}
}
