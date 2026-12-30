import type {AttentionItem} from './index';
import type {AttentionStage,AttentionOutcomes,AttentionOutcome,NextAction} from './attention-outcomes';
import {unattributed} from './attention-outcomes';
import {awaitingReceipt} from './attention-receipts';
import type {VerificationState} from './attention';
import type {ResolutionPlan} from './planner/resolution-planner';
import type {ResolutionLink,TaskPatch} from './task-activity';
import type {ThreadView} from './threads/registry';
import type {Recovery} from './recent-recoveries';

export interface OverviewTask {
    id:string;title:string;thread?:ThreadView|undefined;lastDelivery?:{filename:string;number?:number|undefined;message:string;attempt:number}|undefined;history:readonly TaskPatch[];links?:readonly ResolutionLink[];
}
export interface OverviewAction {
    stage:AttentionStage;number?:number|undefined;session?:string|undefined;deliverySession?:string|undefined;filename:string;delivery:string;message?:string|undefined;status:OverviewResult;state:string;next:OverviewNext;
}
export interface TaskOverviewRow {
    id:string;title:string;closed:boolean;latest:string;message?:string|undefined;result:OverviewResult;actions:OverviewAction[];ignored:number;
}
export interface OverviewHead {
    project:string;revision:string;check:VerificationState;dirty:boolean;headMoved:boolean;session?:string|undefined;
    lastReceipt?:{number:number;task:string;change:string}|undefined;
}
const verificationPending=(state:string)=>['check pending','check required','check queued','check running','check offered','check deferred','check inconclusive'].includes(state);
export type OverviewResult=
    | {kind:'state';state:string}
    | {kind:'attention';item:AttentionItem}
    | {kind:'recovered';recovery:Recovery}
    | {kind:'resolved'|'correction';number:number}
    | {kind:'verified-scopes';numbers:readonly number[]}
    | {kind:'ignored';result:OverviewResult}
    | {kind:'ready'|'recorded-pass'|'recorded-failure'|'unknown'|'no-delivery'|'awaiting'|'response-ready'|'verified'|'historical-failure'};
const uncertainVerification=(state:string):OverviewResult=>verificationPending(state)?{kind:'awaiting'}:{kind:'state',state};

const deliveryLabel=(number:number|undefined,name:string)=>(number===undefined?'':'#'+number+' ')+name;
const patchLabel=(p:TaskPatch)=>deliveryLabel(p.number,p.filename)+
    (p.manifest&&p.manifest.change.attempt>1?' (attempt '+p.manifest.change.attempt+')':'');
const latestDelivery=(t:OverviewTask)=>t.history.find(r=>r.session.endsWith('-patch-receive')||r.session.endsWith('-patch-commit')||r.state==='ignored — present')??t.history[0];
const actionIdentity=(a:OverviewAction,p:TaskPatch)=>(a.deliverySession??a.session)===p.session||!a.session&&a.number===p.number&&a.filename===p.filename;
export type OverviewNext=NextAction|{kind:'await-verification'}|{kind:'await-conversation'}|{kind:'inspect-unfinished'};
function overviewAction(outcome:AttentionOutcome):OverviewAction{
    const {stage,item:a,action}=outcome;
    const status:OverviewResult=a.correction||a.investigationResult?.noChange||a.checkedRevision||awaitingReceipt(a)||a.state==='rebase required'?{kind:'attention',item:a}:uncertainVerification(a.state);
    const next:OverviewNext=stage==='ignored'?{kind:'none'}:stage==='resolutionRequested'?{kind:'await-conversation'}:
        status.kind==='awaiting'||action.kind==='verify'?{kind:'await-verification'}:
        action.kind==='wait'?{kind:'inspect-unfinished'}:action;
    return {stage,number:a.number,session:a.session,deliverySession:a.deliverySession,filename:a.filename,delivery:deliveryLabel(a.number,a.filename),message:a.message??a.subject,status,state:a.state,next};
}
function resultFor(latest:TaskPatch|undefined,t:OverviewTask,actions:readonly OverviewAction[],plan:ResolutionPlan|undefined,recovered:readonly Recovery[]):OverviewResult{
    const thread=t.thread;
    if(!latest&&actions.some(a=>a.stage==='incoming'||a.state==='ready'))return {kind:'ready'};
    if(!latest)return thread?.deliveryFile?thread.check?.state==='passed'?{kind:'recorded-pass'}:
        thread.check?.state==='pending'?{kind:'awaiting'}:thread.check?.state==='failed'?{kind:'recorded-failure'}:{kind:'unknown'}:{kind:'no-delivery'};
    const outstanding=actions.find(a=>a.stage!=='ignored'&&actionIdentity(a,latest));
    if(outstanding)return outstanding.status;
    const recovery=recovered.find(r=>r.patch.session===latest.session);
    if(recovery)return {kind:'recovered',recovery};
    const corrections=plan?.corrections.filter(c=>c.target.session===latest.session&&c.target.key===latest.key&&c.target.number===latest.number)??[];
    const proved=corrections.find(c=>c.proof);
    if(proved)return {kind:'resolved',number:proved.response.number};
    if(corrections.length)return {kind:'correction',number:corrections.at(-1)!.response.number};
    const incoming=t.links?.find(l=>l.target.session===latest.session&&l.target.key===latest.key&&l.target.number===latest.number&&l.state==='received — new');
    if(incoming)return {kind:'response-ready'};
    if(plan?.verified.some(v=>v.session===latest.session))return {kind:'verified'};
    const scopes=plan?.corrections.filter(c=>c.response.session===latest.session&&c.proof)??[];
    if(scopes.length)return {kind:'verified-scopes',numbers:[...new Set(scopes.map(c=>c.target.number))]};
    const ignored=actions.find(a=>a.stage==='ignored'&&actionIdentity(a,latest));
    if(ignored)return {kind:'ignored',result:ignored.status};
    if(plan?.unverified.some(v=>v.session===latest.session))return {kind:'awaiting'};
    if(latest.state==='check failed'&&plan?.outstandingChecks.some(v=>v.outcome==='failed'&&(v.session===latest.session||v.batch?.members.some(m=>m.session===latest.session))))return {kind:'state',state:'check failed — see project actions'};
    return latest.state==='verified'?{kind:'recorded-pass'}:latest.state==='check failed'?{kind:'historical-failure'}:uncertainVerification(latest.state);
}
function newRow(t:OverviewTask,actions:OverviewAction[],plan:ResolutionPlan|undefined,recovered:readonly Recovery[]):TaskOverviewRow{
    const latest=latestDelivery(t);
    // Some batch members have no separate attention item. Preserve the
    // planner's explicit unverified integration without inventing a check.
    for(const v of plan?.unverified??[])if(v.task?.id===t.id&&!actions.some(a=>a.session===v.session||a.number===v.number)){
        actions.push({stage:'needsAttention',number:v.number,session:v.session,filename:v.key,delivery:deliveryLabel(v.number,v.key),status:{kind:'awaiting'},state:v.state,next:{kind:'await-verification'}});
    }
    const result=resultFor(latest,t,actions,plan,recovered);
    const rank=(a:OverviewAction)=>{
        const index=t.history.findIndex(p=>actionIdentity(a,p));
        if(index>=0)return index;
        const fallback=t.history.findIndex(p=>p.number===a.number);
        return fallback>=0?fallback:Number.MAX_SAFE_INTEGER;
    };
    const outstanding=actions.filter(a=>a.stage!=='ignored').sort((a,b)=>rank(a)-rank(b)).map(a=>{
        // A new attempt can inherit an earlier receipt number/session. Its
        // actual inbox filename and message must not be replaced by history.
        if(a.status.kind==='attention'&&awaitingReceipt(a.status.item))return a;
        // A later standalone check can refer to the same numbered delivery.
        // Use the recorded name only for presentation, not as check identity.
        const patch=t.history.find(p=>actionIdentity(a,p))??(a.state==='present'?undefined:t.history.find(p=>p.number===a.number));
        return patch?{...a,filename:patch.filename,delivery:patchLabel(patch),message:patch.message??a.message??patch.subject}:a;
    });
    return {id:t.id,title:t.title,closed:t.thread?.state==='closed',
        latest:latest?patchLabel(latest):t.lastDelivery?deliveryLabel(t.lastDelivery.number,t.lastDelivery.filename)+(t.lastDelivery.attempt>1?' (attempt '+t.lastDelivery.attempt+')':''):t.thread?.deliveryFile??actions.find(a=>a.state==='ready')?.filename??'—',
        message:latest?.message??latest?.subject??t.lastDelivery?.message,result,actions:outstanding,ignored:actions.filter(a=>a.stage==='ignored').length};
}
const priority=(r:TaskOverviewRow)=>r.actions.some(a=>a.stage!=='resolutionRequested'&&a.next.kind!=='await-verification')?0:r.actions.some(a=>a.next.kind==='await-verification')?1:r.actions.length?2:3;

/** A read-only projection of the existing attention/action view. Neither the
 * clipboard nor an unfinished session establishes conversational/process liveness. */
export function projectTaskOverview(tasks:readonly OverviewTask[],groups:AttentionOutcomes,plan:ResolutionPlan|undefined,recovered:readonly Recovery[]){
    const byTask=new Map<string|undefined,OverviewAction[]>();
    for(const outcomes of Object.values(groups))for(const a of outcomes){
        const taskId=unattributed(a.item)?undefined:a.item.thread;
        const bucket=byTask.get(taskId)??[];bucket.push(overviewAction(a));byTask.set(taskId,bucket);
    }
    const rows=tasks.map(t=>newRow(t,byTask.get(t.id)??[],plan,recovered)).sort((a,b)=>priority(a)-priority(b)||a.title.localeCompare(b.title)||a.id.localeCompare(b.id));
    return {rows,failedScopes:plan?.failures.filter(f=>f.failure.stable&&f.actionability!=='ignored'&&plan.headSession!==undefined&&f.observedSessions.includes(plan.headSession))??[],otherActions:(byTask.get(undefined)??[]).filter(a=>a.stage!=='ignored'),
        ignored:groups.ignored.length};
}
export type HeadAdvice={kind:'moved'|'dirty'|'pending'|'verified'|'verify'|'inspect-plan'}|{kind:'inspect-session';session:string};
export function headAdvice(head:Pick<OverviewHead,'check'|'dirty'|'headMoved'|'session'>):HeadAdvice{
    if(head.headMoved)return {kind:'moved'};
    if(head.dirty)return {kind:'dirty'};
    if(head.check==='pending')return {kind:'pending'};
    if(head.check==='failed')return head.session?{kind:'inspect-session',session:head.session}:{kind:'inspect-plan'};
    return {kind:head.check==='passed'?'verified':'verify'};
}
