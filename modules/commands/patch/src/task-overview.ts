import type {AttentionOutcomes} from './attention-outcomes';
import type {ResolutionPlan} from './planner/resolution-planner';
import type {Recovery} from './recent-recoveries';
import {recoveryStatus} from './recent-recoveries';
import {subject} from './delivery/commit-trailers';
import {historyTable} from '@laoban/command-history';
import {formatNextAction,statusLabel,receiptStatus} from './attention-actions';
import {projectTaskOverview,headAdvice} from './task-overview-model';
import {describeFailure} from './planner/format-plan';
import type {HeadAdvice,OverviewResult,OverviewTask,OverviewHead,OverviewAction as ActionDecision,TaskOverviewRow as RowDecision} from './task-overview-model';
export type {OverviewTask,OverviewHead} from './task-overview-model';
export type OverviewAction=Omit<ActionDecision,'next'|'state'|'status'>&{next:string;status:string};
export type TaskOverviewRow=Omit<RowDecision,'actions'|'result'>&{actions:OverviewAction[];result:string};
export function formatResult(result:OverviewResult,receiptLabels=false):string{
    switch(result.kind){
        case 'state':return result.state;
        case 'attention':return receiptLabels?receiptStatus(result.item,statusLabel(result.item)):statusLabel(result.item);
        case 'recovered':return recoveryStatus(result.recovery);
        case 'resolved':return 'failure resolved by #'+result.number;
        case 'correction':return 'correction #'+result.number+' integrated — verify scope';
        case 'verified-scopes':return 'scope verified for '+result.numbers.map(n=>'#'+n).join(', ');
        case 'ignored':return 'ignored — '+formatResult(result.result,receiptLabels);
        case 'ready':return receiptLabels?'Not received — ready':'ready to receive';
        case 'recorded-pass':return 'recorded pass';
        case 'recorded-failure':return 'recorded failure';
        case 'unknown':return 'verification unknown';
        case 'no-delivery':return 'no delivery yet';
        case 'awaiting':return 'awaiting verification';
        case 'response-ready':return receiptLabels?'Not received — response ready':'response ready to receive';
        case 'verified':return 'verified';
        case 'historical-failure':return 'historical failure';
    }
}
const overviewAction=({state:_state,...a}:ActionDecision,receiptLabels:boolean):OverviewAction=>({...a,status:formatResult(a.status,receiptLabels),next:
    a.next.kind==='await-conversation'?'Paste handover'+(a.number===undefined?'':' #'+a.number)+' / await response':
    a.next.kind==='await-verification'?'Verify when ready (see HEAD)':
    a.next.kind==='inspect-unfinished'?'Inspect unfinished receive: patch status --full':formatNextAction(a.next)});
export function formatOverview(model:ReturnType<typeof projectTaskOverview>,receiptLabels=false){
    return {...model,rows:model.rows.map(r=>({...r,result:formatResult(r.result,receiptLabels),actions:r.actions.map(a=>overviewAction(a,receiptLabels))})),failedScopes:model.failedScopes.map(describeFailure),otherActions:model.otherActions.map(a=>overviewAction(a,receiptLabels))};
}
export const taskOverview=(tasks:readonly OverviewTask[],groups:AttentionOutcomes,plan:ResolutionPlan|undefined,recovered:readonly Recovery[])=>
    formatOverview(projectTaskOverview(tasks,groups,plan,recovered),true);

export function formatHeadAdvice(advice:HeadAdvice):string{
    return advice.kind==='moved'?'HEAD changed during inspection; run task status again.':
        advice.kind==='dirty'?'Working tree dirty; run git status --short and review/save changes before verification.':
        advice.kind==='pending'?'Verification unfinished; if no check is running: laoban check --all --build':
        advice.kind==='inspect-session'?'Inspect failure: laoban admin log --failure --session '+advice.session+' --clip':
        advice.kind==='inspect-plan'?'Inspect failure: laoban patch plan --full':
        advice.kind==='verified'?'Current HEAD verified.':'Verify HEAD: laoban check --all --build';
}
export function overviewHead(head:OverviewHead,recommendation=''):string{
    const suffix=head.dirty?' (working tree dirty)':head.headMoved?' (HEAD moved)':'';
    const next=head.check==='failed'&&recommendation?recommendation.trimEnd():formatHeadAdvice(headAdvice(head));
    const last=head.lastReceipt;
    return 'Tasks — '+head.project+'\nHEAD '+head.revision.slice(0,12)+' — '+head.check.toUpperCase()+suffix+'\n'+next+'\n'+
        (last?'Latest receipt: #'+last.number+' '+last.task+' — '+last.change+'\n':'');
}

// Compact names preserve the identifying end (including .zip or attempt).
const columnWidth=36;
export function compactPatchName(name:string):string{
    if(name.length<=columnWidth)return name;
    const left=21;
    return name.slice(0,left)+'…'+name.slice(-(columnWidth-left-1));
}
export function compactSubject(message:string):string{
    const first=subject(message);
    if(first.length<=columnWidth)return first;
    const prefix=first.slice(0,columnWidth-1);
    const boundary=prefix.lastIndexOf(' ');
    return (boundary>=columnWidth/2?prefix.slice(0,boundary):prefix).trimEnd()+'…';
}
/** Keep the ordinary table bounded; full messages remain readable as continuation rows. */
export function messageRows(cells:string[],column:number,message:string|undefined,full=false):string[][]{
    if(!message)return [[...cells.slice(0,column),'—',...cells.slice(column)]];
    const lines=full?message.trim().split(/\r?\n/):[compactSubject(message)];
    return lines.map((line,i)=>i===0?[...cells.slice(0,column),line,...cells.slice(column)]:Array.from({length:cells.length+1},(_,j)=>j===column?line:''));
}
function taskTableRows(rows:readonly TaskOverviewRow[],fullMessage:boolean):string[][]{
    return rows.flatMap(r=>{
        const title=r.title+(rows.some(t=>t.id!==r.id&&t.title===r.title)?' ('+r.id+')':'')+(r.closed?' (closed)':'');
        // Display each action, even when the next command is identical. Only
        // tasks without work fall back to the last recorded delivery.
        return r.actions.length?r.actions.flatMap((a,i)=>messageRows([i===0?title:'',compactPatchName(a.delivery),a.status==='ready'?'ready to receive':a.status,a.next],2,a.message,fullMessage)):
            messageRows([title,compactPatchName(r.latest),r.result,'No outstanding action'],2,r.message,fullMessage);
    });
}
export function formatTaskOverview(head:OverviewHead,overview:ReturnType<typeof taskOverview>,recovered:readonly Recovery[],fullMessage=false,recommendation=''):string{
    const lines=[overviewHead(head,recommendation),head.check==='failed'?'':recommendation];
    if(head.check==='failed'&&overview.failedScopes.length)lines.push('Failed scope: '+overview.failedScopes.slice(0,3).join('; ')+'\n');
    if(!overview.rows.length)lines.push('No active development tasks.\n');
    else lines.push(historyTable([['TASK','PATCH FILE','COMMIT MESSAGE','RESULT','NEXT ACTION'],...taskTableRows(overview.rows,fullMessage)]));
    if(overview.otherActions.length)lines.push('\nOther project actions\n'+historyTable([['DELIVERY','STATUS','NEXT ACTION'],...overview.otherActions.map(a=>[compactPatchName(a.delivery),a.status,a.next])]));
    if(recovered.length)lines.push('\nRecently recovered\n'+historyTable([['#','TASK','PATCH FILE','COMMIT MESSAGE','RESULT'],...recovered.slice(0,5).flatMap(r=>messageRows([String(r.patch.number),r.patch.manifest?.thread.title??'—',compactPatchName(r.patch.filename),recoveryStatus(r)],3,r.patch.message??r.patch.subject,fullMessage))]));
    if(overview.ignored)lines.push('\n'+overview.ignored+' ignored (evidence retained; patch status --full)\n');
    lines.push('\nDetails: task status "<task>" or task status --full; --full-message shows complete commit messages.\n');
    return lines.join('');
}
