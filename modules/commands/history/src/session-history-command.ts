import {findWorkspaceRoot} from '@laoban/config-discovery';
import type {ErrorsOr} from '@laoban/errors';
import {compileSessionQuery,querySessionHistory} from '@laoban/session';
import type {SessionHistoryOptions,SessionHistoryRow} from '@laoban/session';
export {compileSessionQuery,sessionHistoryRow} from '@laoban/session';
export type {SessionHistoryOptions,SessionHistoryRow} from '@laoban/session';
import type {ExecutionContext} from '@laoban/observability';
import type {HistoryCommandServices} from './index';
import {reportOutcome} from '@laoban/command-support';
import {historyTable} from './history-command';

export function renderSessionHistory(root:string,rows:readonly SessionHistoryRow[],json:boolean):string{
    if(json)return JSON.stringify({root,rows})+'\n';
    const changed=(row:SessionHistoryRow)=>row.git?.kind==='repository'&&row.gitAtEnd?.kind==='repository'&&row.gitAtEnd.commitSha!==row.git.commitSha;
    const hasChanges=rows.some(changed);
    return historyTable([['SESSION','COMMAND','STATUS','COMMIT','DIRTY','MESSAGE',...(hasChanges?['END COMMIT','END MESSAGE']:[])],...rows.map(row=>{
        const git=row.git?.kind==='repository'?row.git:undefined;
        return [row.session,row.commandLine??'',row.status,git?.commitSha?.slice(0,12)??'',git===undefined?'?':git.dirty?'yes':'',
            git?.commitMessage?.split(/\r?\n/,1)[0]??'',...(hasChanges?changed(row)&&row.gitAtEnd?.kind==='repository'?[row.gitAtEnd.commitSha?.slice(0,12)??'',row.gitAtEnd.commitMessage?.split(/\r?\n/,1)[0]??'']:['','']:[])];
    })]);
}
export async function inspectSessionHistory(context:ExecutionContext,services:HistoryCommandServices,options:SessionHistoryOptions):Promise<void>{
    const report=<T>(x:ErrorsOr<T>)=>reportOutcome(x,services.error);
    const query=report(compileSessionQuery(options));
    const root=report(await findWorkspaceRoot(services.configFiles,options.directory??services.cwd()));
    const rows=report(await querySessionHistory(services.sessionData,root,query));
    context.output(renderSessionHistory(root,rows,options.json===true));
}
