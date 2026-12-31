import {isDocumentObject} from '@laoban/config-discovery';
import {errors,value,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {isGitSnapshot} from '@laoban/module-discovery';
import type {GitSnapshot} from '@laoban/module-discovery';
import {selectSessionHistory} from './session-history';
import type {SessionHistoryRecord,SessionDataAccess} from './session-history';
import {validObservationSession} from './observation';
import {invocationGit} from './session-git';

export interface SessionHistoryOptions {
    directory?:string;json?:boolean;last?:string;all?:boolean;command?:string;status?:string;
    failed?:boolean;successful?:boolean;dirty?:boolean;clean?:boolean;message?:string;commit?:string;session?:string;
}
type Status='passed'|'failed'|'unknown'|'timed-out';
export interface SessionHistoryRow extends SessionHistoryRecord {
    readonly command:string|null;readonly commandLine:string|null;readonly status:Status;readonly git:GitSnapshot|null;readonly gitAtEnd?:GitSnapshot;
}
export function sessionHistoryRow(record:SessionHistoryRecord):SessionHistoryRow{
    const inv=isDocumentObject(record.invocation)?record.invocation:undefined;
    const metadata=isDocumentObject(inv?.metadata)?inv.metadata:undefined;
    const request=isDocumentObject(inv?.request)?inv.request:undefined;
    const command=typeof metadata?.command==='string'?metadata.command:typeof request?.name==='string'?request.name:
        typeof request?.command==='string'?'run':null;
    const args=Array.isArray(inv?.args)&&inv.args.every(a=>typeof a==='string')?inv.args as string[]:[];
    const quote=(s:string)=>/^[\w@./:+-]+$/.test(s)?s:JSON.stringify(s);
    const options=isDocumentObject(inv?.options)?inv.options:undefined;
    const mode=options?.mode==='build'||options?.mode==='failing'?' --'+options.mode:'';
    const selection=isDocumentObject(metadata?.selection)?metadata.selection:undefined;
    const flags=['module','component','project','folder','directory','workers'].flatMap(key=>{
        const v=selection?.[key];return typeof v==='string'?['--'+key,quote(v)]:[];
    });
    if(options?.linksOrder==='reverse'||typeof options?.linksOrder==='boolean')flags.push('--links-order',options.linksOrder==='reverse'?'reverse':options.linksOrder?'forward':'none');
    if(selection?.all===true)flags.push('--all');
    const commandLine=command===null?null:[quote(command),...(command==='run'&&typeof request?.command==='string'?[quote(request.command)]:[]),...args.map(quote)].join(' ')+mode+(flags.length?' '+flags.join(' '):'');
    const completion=isDocumentObject(record.completionMetadata)?record.completionMetadata.git:undefined;
    return {...record,...(isGitSnapshot(completion)?{gitAtEnd:completion}:{}),command,commandLine,status:record.succeeded===null?record.timedOut?'timed-out':'unknown':record.succeeded?'passed':'failed',git:invocationGit(inv)??null};
}
export interface SessionQuery {readonly count:number|null;readonly matches:(row:SessionHistoryRow)=>boolean}
export function compileSessionQuery(options:SessionHistoryOptions):ErrorsOr<SessionQuery>{
    const count=options.all?null:options.last===undefined?10:Number(options.last);
    if(options.all&&options.last!==undefined)return errors('Choose --all or --last');
    if(count!==null&&(!Number.isSafeInteger(count)||count<=0||options.last!==undefined&&!/^\d+$/.test(options.last)))return errors('Expected a positive integer for --last');
    if([options.failed,options.successful,options.status!==undefined].filter(Boolean).length>1)return errors('Choose one of --status, --failed or --successful');
    const status=options.failed?'failed':options.successful?'passed':options.status;
    if(status!==undefined&&!['passed','failed','unknown','timed-out'].includes(status))return errors('Expected passed, failed, unknown or timed-out for --status');
    if(options.dirty&&options.clean)return errors('Choose --dirty or --clean');
    if(options.session!==undefined&&!validObservationSession(options.session))return errors('Invalid session identifier');
    if(options.commit!==undefined&&!/^[0-9a-f]{1,64}$/i.test(options.commit))return errors('Expected hexadecimal commit SHA or prefix');
    let command:RegExp|undefined;
    try{command=options.command===undefined?undefined:new RegExp(options.command);}
    catch(e){return errors('--command: invalid regex: '+(e instanceof Error?e.message:String(e)));}
    const match=(row:SessionHistoryRow)=>{
        const git=row.git?.kind==='repository'?row.git:undefined;
        return (command===undefined||row.commandLine!==null&&command.test(row.commandLine))&&
            (status===undefined||row.status===status)&&
            (options.session===undefined||row.session===options.session)&&
            (!options.dirty||git?.dirty===true)&&(!options.clean||git?.dirty===false)&&
            (options.message===undefined||git?.commitMessage?.toLowerCase().includes(options.message.toLowerCase())===true)&&
            (options.commit===undefined||git?.commitSha?.startsWith(options.commit.toLowerCase())===true);
    };
    return value({count,matches:match});
}
export async function querySessionHistory(data:SessionDataAccess,root:string,query:SessionQuery):Promise<ErrorsOr<readonly SessionHistoryRow[]>>{
    return mapErrorsOr(await data.history(root),records=>selectSessionHistory(records.map(sessionHistoryRow),query.matches,query.count));
}
