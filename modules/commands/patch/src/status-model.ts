import type {AttentionView,AttentionItem} from './index';
import {resolutionDecision,canResolve} from './attention-selection';
import type {ResolutionDecision} from './attention-selection';
import {attentionOutcomes,active,nextActionDecision,resolutionAction} from './attention-outcomes';
import type {NextAction,AttentionOutcomes} from './attention-outcomes';
import {isIgnored,isRequested,awaitingReceipt} from './attention-receipts';
import {recentRecoveries} from './recent-recoveries';
import type {Recovery} from './recent-recoveries';
import {recommendation} from './resolution-recommendation';

export const acquireRecoveries=(view:AttentionView)=>recentRecoveries(view.history,view.evidence,view.links,view.revision,view.ancestor,view.history.length,view.plan?.verificationAssessment);
export const visibleRecoveries=(items:readonly AttentionItem[],recovered:readonly Recovery[])=>recovered.filter(r=>
    !items.some(i=>i.key===r.patch.key&&(!!i.correction||i.failureIds?.length&&canResolve(i))));
export function detailOutcome(item:AttentionItem,decision:ResolutionDecision){
    const action:NextAction=isIgnored(item)?{kind:'none'}:nextActionDecision(item,decision);
    return {item,action};
}
/** Only rearrange the text projection, never the resolution queue or JSON. */
export function receiptGroups(outcomes:AttentionOutcomes):AttentionOutcomes{
    return {...outcomes,
        incoming:[...outcomes.incoming,...outcomes.needsAttention.filter(o=>awaitingReceipt(o.item))],
        needsAttention:outcomes.needsAttention.filter(o=>!awaitingReceipt(o.item))};
}

export function projectPatchStatus(snapshot:AttentionView,recovered:readonly Recovery[],limit:number,full=false){
    const {threads,history,resolutions,evidence,ancestor,plan,threadDeliveries,commits:_commits,normalised,decision:_decision,...view}=snapshot;
    const decision=resolutionDecision(snapshot);
    const visibleRecovered=visibleRecoveries(view.items,recovered).slice(0,limit);
    const seenVerified=new Set<string>();
    const verified=new Set(plan?.verified.map(d=>d.session));
    const recent=history.filter(r=>{if((r.state!=='verified'&&!verified.has(r.session))||seenVerified.has(r.key)||view.items.some(i=>i.revision===r.revision&&i.state==='check failed'))return false;seenVerified.add(r.key);return true;}).slice(0,limit);
    const outcomes=attentionOutcomes(view.items,view.links,history,decision);
    const recoveredKeys=new Set(visibleRecovered.map(r=>r.patch.key));
    const visibleRecent=recent.filter(r=>!recoveredKeys.has(r.key));
    const groups=full?[
        ['Ignored',view.items.filter(i=>isIgnored(i))],
        ['Not received',view.items.filter(i=>!isIgnored(i)&&(!isRequested(i)||!!i.responses?.length)&&awaitingReceipt(i))],
        ['Needs your attention',view.items.filter(i=>!isIgnored(i)&&(!isRequested(i)||!!i.responses?.length)&&!awaitingReceipt(i)&&!active(i))],
        ['In progress',view.items.filter(i=>active(i))],
        ['Resolution requested (clipboard prepared)',view.items.filter(i=>!isIgnored(i)&&isRequested(i)&&!i.responses?.length)]
    ] as const:[];
    const fullGroups=groups.map(([title,items])=>({title,rows:items.map(item=>detailOutcome(item,decision))}));
    const failedScopes=plan?.headVerification==='failed'&&view.session?plan.failures.filter(f=>f.failure.stable&&f.observedSessions.includes(view.session!)).slice(0,3):[];
    return {view,history,decision,outcomes,next:recommendation(resolutionAction(snapshot,decision)),recent,visibleRecovered,visibleRecent,fullGroups,failedScopes,
        failureSession:plan?.headVerification==='failed'?view.session:undefined};
}

export function projectThreads(view:AttentionView,all=false){
    const existing=new Map(view.threads.map(t=>[t.id,{...t,state:t.state as string}]));
    for(const i of view.items)if(i.thread&&!existing.has(i.thread))existing.set(i.thread,{id:i.thread,title:i.title??i.thread,state:'incoming'});
    const rows=[...existing.values()].map(t=>{
        const items=view.items.filter(i=>i.thread===t.id&&!isIgnored(i));
        return {...t,attention:items,summary:items.length?items.map(i=>i.state).filter((x,i,a)=>a.indexOf(x)===i).join(', '):
            t.state==='closed'?'closed':t.revision?'no outstanding deliveries':'no deliveries yet'};
    }).filter(t=>all||t.state!=='closed'||t.attention.length).sort((a,b)=>Number(!!b.attention.length)-Number(!!a.attention.length)||a.id.localeCompare(b.id));
    return rows;
}

export function projectTasks(view:AttentionView,pattern:string|undefined,all=false){
    const tasks=new Map(view.threads.map(t=>[t.id,t.title]));
    for(const row of view.history)if(row.manifest&&!tasks.has(row.manifest.thread.id))tasks.set(row.manifest.thread.id,row.manifest.thread.title);
    for(const row of view.items)if(row.thread&&!tasks.has(row.thread))tasks.set(row.thread,row.title??row.thread);
    const latest=view.history.find(r=>r.manifest&&r.session.endsWith('-patch-receive'));
    let selected:string[];
    if(pattern!==undefined){
        let regex:RegExp;try{regex=new RegExp(pattern,'i');}catch{throw Error('Invalid task regular expression: '+pattern);}
        selected=[...tasks].filter(([id,title])=>regex.test(id)||regex.test(title)).map(([id])=>id);
    }else selected=[...tasks.keys()].filter(id=>all||view.threads.find(t=>t.id===id)?.state!=='closed'||view.items.some(i=>i.thread===id&&!isIgnored(i)));
    // Retain most recent task first in the structured/detail history.
    if(latest?.manifest&&selected.includes(latest.manifest.thread.id))selected=[latest.manifest.thread.id,...selected.filter(id=>id!==latest.manifest!.thread.id)];

    const rows=selected.map(id=>{
        const keys=new Set(view.history.filter(r=>r.manifest?.thread.id===id).map(r=>r.key));
        const history=view.history.filter(r=>keys.has(r.key));
        return {id,title:tasks.get(id)??id,history,attention:view.items.filter(i=>i.thread===id),resolutions:view.resolutions.filter(r=>r.task===id),links:view.links.filter(l=>l.target.key.startsWith(id+'/')||l.response.manifest.thread.id===id||view.resolutions.some(r=>r.task===id&&r.targetSession===l.target.session))};
    });
    const head={project:view.project,revision:view.revision,check:view.check,session:view.session,dirty:view.dirty,headMoved:view.headMoved,
        lastReceipt:latest?.manifest?{number:latest.number,task:tasks.get(latest.manifest.thread.id)??latest.manifest.thread.title,change:latest.manifest.change.id}:undefined};
    return {rows,head};
}

export function projectTaskStatus(view:AttentionView,pattern:string|undefined,all:boolean,decision:ResolutionDecision,detail=false){
    const {rows,head}=projectTasks(view,pattern,all);
    return {rows,head,next:pattern===undefined?recommendation(resolutionAction(view,decision)):undefined,details:detail?rows.map(row=>({...row,actions:row.attention.map(i=>detailOutcome(i,decision))})):[]};
}
