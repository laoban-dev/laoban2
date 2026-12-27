import type {AttentionAction,AttentionStage} from './attention-actions';
import type {VerificationState} from './attention';
import type {ResolutionPlan} from './planner/resolution-planner';
import {describeFailure} from './planner/format-plan';
import type {ResolutionLink,TaskPatch} from './task-activity';
import type {ThreadView} from './threads/registry';
import {recoveryStatus} from './recent-recoveries';
import type {Recovery} from './recent-recoveries';
import {subject} from './delivery/commit-trailers';
import {historyTable} from '@laoban/command-history';

export interface OverviewTask {
    id:string;title:string;thread?:ThreadView|undefined;lastDelivery?:{filename:string;number?:number|undefined;message:string;attempt:number}|undefined;history:readonly TaskPatch[];links?:readonly ResolutionLink[];
}
export interface OverviewAction {
    stage:AttentionStage;number?:number|undefined;session?:string|undefined;deliverySession?:string|undefined;filename:string;delivery:string;message?:string|undefined;status:string;next:string;
}
export interface TaskOverviewRow {
    id:string;title:string;closed:boolean;latest:string;message?:string|undefined;result:string;actions:OverviewAction[];ignored:number;
}
export interface OverviewHead {
    project:string;revision:string;check:VerificationState;dirty:boolean;headMoved:boolean;session?:string|undefined;
    lastReceipt?:{number:number;task:string;change:string}|undefined;
}
const verificationPending=(state:string)=>['check pending','check required','check queued','check running','check offered','check deferred','check inconclusive'].includes(state);
const uncertainVerification=(state:string)=>verificationPending(state)?'awaiting verification':state;
const label=(n:number|undefined)=>n===undefined?'':' #'+n;
const deliveryLabel=(number:number|undefined,name:string)=>(number===undefined?'':'#'+number+' ')+name;
const patchLabel=(p:TaskPatch)=>deliveryLabel(p.number,p.filename)+
    (p.manifest&&p.manifest.change.attempt>1?' (attempt '+p.manifest.change.attempt+')':'');
const latestDelivery=(t:OverviewTask)=>t.history.find(r=>r.session.endsWith('-patch-receive')||r.session.endsWith('-patch-commit'))??t.history[0];
const actionIdentity=(a:OverviewAction,p:TaskPatch)=>(a.deliverySession??a.session)===p.session||!a.session&&a.number===p.number&&a.filename===p.filename;
function overviewAction(stage:AttentionStage,a:AttentionAction):OverviewAction{
    const status=uncertainVerification(a.status.split(' (')[0]!);
    const next=stage==='ignored'?'—':stage==='resolutionRequested'?'Paste handover'+label(a.number)+' / await response':
        status==='awaiting verification'||a.nextAction.startsWith('laoban check --all')?'Verify when ready (see HEAD)':
        a.nextAction==='Wait / check status'?'Inspect unfinished receive: patch status --full':a.nextAction;
    return {stage,number:a.number,session:a.session,deliverySession:a.deliverySession,filename:a.filename,delivery:deliveryLabel(a.number,a.filename),message:a.message??a.subject,status,next};
}
function resultFor(latest:TaskPatch|undefined,t:OverviewTask,actions:readonly OverviewAction[],plan:ResolutionPlan|undefined,recovered:readonly Recovery[]):string{
    const thread=t.thread;
    if(!latest&&actions.some(a=>a.stage==='incoming'||a.status==='ready'))return 'ready to receive';
    if(!latest)return thread?.deliveryFile?thread.check?.state==='passed'?'recorded pass':
        thread.check?.state==='pending'?'awaiting verification':thread.check?.state==='failed'?'recorded failure':'verification unknown':'no delivery yet';
    const outstanding=actions.find(a=>a.stage!=='ignored'&&actionIdentity(a,latest));
    if(outstanding)return outstanding.status;
    const recovery=recovered.find(r=>r.patch.session===latest.session);
    if(recovery)return recoveryStatus(recovery);
    const corrections=plan?.corrections.filter(c=>c.target.session===latest.session&&c.target.key===latest.key&&c.target.number===latest.number)??[];
    const proved=corrections.find(c=>c.proof);
    if(proved)return 'failure resolved by #'+proved.response.number;
    if(corrections.length)return 'correction #'+corrections.at(-1)!.response.number+' integrated — verify scope';
    const incoming=t.links?.find(l=>l.target.session===latest.session&&l.target.key===latest.key&&l.target.number===latest.number&&l.state==='received — new');
    if(incoming)return 'response ready to receive';
    if(plan?.verified.some(v=>v.session===latest.session))return 'verified';
    const scopes=plan?.corrections.filter(c=>c.response.session===latest.session&&c.proof)??[];
    if(scopes.length)return 'scope verified for '+[...new Set(scopes.map(c=>'#'+c.target.number))].join(', ');
    const ignored=actions.find(a=>a.stage==='ignored'&&actionIdentity(a,latest));
    if(ignored)return 'ignored — '+ignored.status;
    if(plan?.unverified.some(v=>v.session===latest.session))return 'awaiting verification';
    return latest.state==='verified'?'recorded pass':latest.state==='check failed'?'historical failure':uncertainVerification(latest.state);
}
function newRow(t:OverviewTask,actions:OverviewAction[],plan:ResolutionPlan|undefined,recovered:readonly Recovery[]):TaskOverviewRow{
    const latest=latestDelivery(t);
    // Some batch members have no separate attention item. Preserve the
    // planner's explicit unverified integration without inventing a check.
    for(const v of plan?.unverified??[])if(v.task?.id===t.id&&!actions.some(a=>a.session===v.session||a.number===v.number)){
        actions.push({stage:'needsAttention',number:v.number,session:v.session,filename:v.key,delivery:deliveryLabel(v.number,v.key),status:'awaiting verification',next:'Verify when ready (see HEAD)'});
    }
    const result=resultFor(latest,t,actions,plan,recovered);
    const rank=(a:OverviewAction)=>{
        const index=t.history.findIndex(p=>actionIdentity(a,p));
        if(index>=0)return index;
        const fallback=t.history.findIndex(p=>p.number===a.number);
        return fallback>=0?fallback:Number.MAX_SAFE_INTEGER;
    };
    const outstanding=actions.filter(a=>a.stage!=='ignored').sort((a,b)=>rank(a)-rank(b)).map(a=>{
        // A later standalone check can refer to the same numbered delivery.
        // Use the recorded name only for presentation, not as check identity.
        const patch=t.history.find(p=>actionIdentity(a,p))??t.history.find(p=>p.number===a.number);
        return patch?{...a,filename:patch.filename,delivery:patchLabel(patch),message:patch.message??a.message??patch.subject}:a;
    });
    return {id:t.id,title:t.title,closed:t.thread?.state==='closed',
        latest:latest?patchLabel(latest):t.lastDelivery?deliveryLabel(t.lastDelivery.number,t.lastDelivery.filename)+(t.lastDelivery.attempt>1?' (attempt '+t.lastDelivery.attempt+')':''):t.thread?.deliveryFile??actions.find(a=>a.status==='ready')?.filename??'—',
        message:latest?.message??latest?.subject??t.lastDelivery?.message,result,actions:outstanding,ignored:actions.filter(a=>a.stage==='ignored').length};
}
const priority=(r:TaskOverviewRow)=>r.actions.some(a=>a.stage!=='resolutionRequested'&&a.next!=='Verify when ready (see HEAD)')?0:r.actions.some(a=>a.next==='Verify when ready (see HEAD)')?1:r.actions.length?2:3;

/** A read-only projection of the existing attention/action view. Neither the
 * clipboard nor an unfinished session establishes conversational/process liveness. */
export function taskOverview(tasks:readonly OverviewTask[],groups:Record<AttentionStage,AttentionAction[]>,plan:ResolutionPlan|undefined,recovered:readonly Recovery[]){
    const byTask=new Map<string|undefined,OverviewAction[]>();
    for(const [stage,rows] of Object.entries(groups) as [AttentionStage,AttentionAction[]][])for(const a of rows){
        const bucket=byTask.get(a.taskId)??[];bucket.push(overviewAction(stage,a));byTask.set(a.taskId,bucket);
    }
    const rows=tasks.map(t=>newRow(t,byTask.get(t.id)??[],plan,recovered)).sort((a,b)=>priority(a)-priority(b)||a.title.localeCompare(b.title)||a.id.localeCompare(b.id));
    return {rows,failedScopes:plan?.failures.filter(f=>f.failure.stable&&f.actionability!=='ignored'&&plan.headSession!==undefined&&f.observedSessions.includes(plan.headSession)).map(describeFailure)??[],otherActions:(byTask.get(undefined)??[]).filter(a=>a.stage!=='ignored'),
        ignored:groups.ignored.length};
}
export function overviewHead(head:OverviewHead):string{
    const suffix=head.dirty?' (working tree dirty)':head.headMoved?' (HEAD moved)':'';
    const next=head.headMoved?'HEAD changed during inspection; run task status again.':head.dirty?'Working tree dirty; inspect changes before verification.':
        head.check==='pending'?'Verification unfinished; if no check is running: laoban check --all --build':
        head.check==='failed'?head.session?'Inspect failure: laoban log --failure --session '+head.session+' --clip':'Inspect failure: laoban patch plan --full':
        head.check==='passed'?'Current HEAD verified.':'Verify HEAD: laoban check --all --build';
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
export function formatTaskOverview(head:OverviewHead,overview:ReturnType<typeof taskOverview>,recovered:readonly Recovery[],fullMessage=false):string{
    const lines=[overviewHead(head)];
    if(head.check==='failed'&&overview.failedScopes.length)lines.push('Failed scope: '+overview.failedScopes.slice(0,3).join('; ')+'\n');
    if(!overview.rows.length)lines.push('No active development tasks.\n');
    else lines.push(historyTable([['TASK','PATCH FILE','COMMIT MESSAGE','RESULT','NEXT ACTION'],...taskTableRows(overview.rows,fullMessage)]));
    if(overview.otherActions.length)lines.push('\nOther project actions\n'+historyTable([['DELIVERY','STATUS','NEXT ACTION'],...overview.otherActions.map(a=>[compactPatchName(a.delivery),a.status,a.next])]));
    if(recovered.length)lines.push('\nRecently recovered\n'+historyTable([['#','TASK','PATCH FILE','COMMIT MESSAGE','RESULT'],...recovered.slice(0,5).flatMap(r=>messageRows([String(r.patch.number),r.patch.manifest?.thread.title??'—',compactPatchName(r.patch.filename),recoveryStatus(r)],3,r.patch.message??r.patch.subject,fullMessage))]));
    if(overview.ignored)lines.push('\n'+overview.ignored+' ignored (evidence retained; patch status --full)\n');
    lines.push('\nDetails: task status "<task>" or task status --full; --full-message shows complete commit messages.\n');
    return lines.join('');
}
