import {isIgnored,isRequested,attentionItemJson} from './attention-receipts';
import type {Output} from '@laoban/observability';
import {historyTable} from '@laoban/command-history';
import type {AttentionView} from './index';
import {attentionActions,actionHeadings,itemTask,nextAction,canResolve} from './attention-actions';
import {resolutionSummary} from './task-activity';
import type {ResolutionLink} from './task-activity';
import {recentRecoveries,recoveryStatus} from './recent-recoveries';
import {describeFailure} from './planner/format-plan';
import {taskOverview,formatTaskOverview,messageRows,compactPatchName} from './task-overview';
import {batchLabel} from './delivery/verification-batch';

interface StatusOptions {json?:boolean;all?:boolean;full?:boolean;fullMessage?:boolean}

/** Render one acquired observation; command invocations still acquire a fresh view. */
export async function presentAttention(snapshot:AttentionView,o:StatusOptions,limit:number,output:Output){
    const {threads,history,resolutions,evidence,ancestor,plan,threadDeliveries,commits:_commits,normalised,...view}=snapshot;
    const recovered=await recentRecoveries(history,evidence,view.links,view.revision,ancestor,history.length,normalised);
    const visibleRecovered=recovered.filter(r=>!view.items.some(i=>i.key===r.patch.key&&(!!i.correction||i.failureIds?.length&&canResolve(i)))).slice(0,limit);
    const seenVerified=new Set<string>();
    const verified=new Set(plan?.verified.map(d=>d.session));
    const recent=history.filter(r=>{if((r.state!=='verified'&&!verified.has(r.session))||seenVerified.has(r.key)||view.items.some(i=>i.revision===r.revision&&i.state==='check failed'))return false;seenVerified.add(r.key);return true;}).slice(0,limit);
    const actions=attentionActions(view.items,view.links,history);
    const recoveredKeys=new Set(visibleRecovered.map(r=>r.patch.key));
    const visibleRecent=recent.filter(r=>!recoveredKeys.has(r.key));
    if(o.json){output(JSON.stringify({...view,items:view.items.map(attentionItemJson),recent,recovered:visibleRecovered,actions},null,2)+'\n');return;}
    output('HEAD '+view.revision.slice(0,12)+' — '+view.check.toUpperCase()+(view.dirty?' (working tree dirty)':view.headMoved?' (HEAD moved)':'')+'\n');
    if(!o.full){
        if(plan?.headVerification==='failed'&&view.session){
            for(const f of plan.failures.filter(f=>f.failure.stable&&f.observedSessions.includes(view.session!)).slice(0,3))
                output('Failed scope: '+describeFailure(f)+'\n');
            output('Failure report: laoban log --failure --session '+view.session+' --clip\n');
        }
        const groups=Object.entries(actions).filter(([stage])=>stage!=='ignored') as [Exclude<keyof typeof actions,'ignored'>,typeof actions.incoming][];
        if(!groups.some(([,rows])=>rows.length))output('No outstanding deliveries\n');
        for(const [stage,rows] of groups){
            if(!rows.length)continue;
            output('\n'+actionHeadings[stage]+'\n');
            output(historyTable([['PATCH FILE','#','TASK','COMMIT MESSAGE','STATUS','NEXT ACTION'],...rows.flatMap(i=>messageRows([
                compactPatchName(i.filename),String(i.number??'—')+(i.resolves.length?' (for '+i.resolves.map(n=>'#'+n).join(', ')+')':''),i.task,i.status,i.nextAction],3,history.find(p=>p.session===(i.deliverySession??i.session))?.message??i.message??i.subject,o.fullMessage))]));
        }
        if(actions.ignored.length)output('\n'+actions.ignored.length+' ignored (see patch status --full)\n');
        if(visibleRecovered.length)output('\nRecently recovered\n'+historyTable([['#','PATCH FILE','TASK','COMMIT MESSAGE','RESULT'],...visibleRecovered.flatMap(r=>messageRows([String(r.patch.number),compactPatchName(r.patch.filename),r.patch.manifest?.thread.title??'—',recoveryStatus(r)],3,r.patch.message??r.patch.subject,o.fullMessage))]));
        if(visibleRecent.length)output('\nRecently verified\n'+historyTable([(visibleRecent.some(r=>r.batch)?['#','PATCH FILE','TASK','COMMIT MESSAGE','VERIFICATION']:['#','PATCH FILE','TASK','COMMIT MESSAGE']),...visibleRecent.flatMap(r=>messageRows([
            String(r.number),compactPatchName(r.filename),r.manifest?.thread.title??'—',...(visibleRecent.some(r=>r.batch)?[r.batch?batchLabel(r.batch,r.session,new Map(history.map(p=>[p.session,p.number]))):'—']:[])],3,r.message??r.subject,o.fullMessage))]));
        return;
    }
    if(!view.items.length)output('No outstanding deliveries\n');
    const groups=[
        ['Ignored',view.items.filter(i=>isIgnored(i))],
        ['Needs your attention',view.items.filter(i=>!isIgnored(i)&&(!isRequested(i)||!!i.responses?.length)&&i.state!=='ready'&&!['integrating','rebase handover','check queued','check running','check offered','check failed — handover'].includes(i.state))],
        ['Incoming',view.items.filter(i=>i.state==='ready')],
        ['In progress',view.items.filter(i=>['integrating','rebase handover','check queued','check running','check offered','check failed — handover'].includes(i.state))],
        ['Resolution requested (clipboard prepared)',view.items.filter(i=>!isIgnored(i)&&isRequested(i)&&!i.responses?.length)]
    ] as const;
    for(const [title,rows] of groups){
        if(!rows.length)continue;
        output('\n'+title+'\n');
        output(historyTable([['PATCH FILE','#','TASK','COMMIT MESSAGE','STATUS','NEXT ACTION'],...rows.flatMap(i=>messageRows([
            i.filename,String(i.number??'—'),itemTask(i),i.responses?.length?i.state+' — '+resolutionSummary(i.responses):i.state,isIgnored(i)?'—':nextAction(i)],3,history.find(p=>p.session===(i.deliverySession??i.session))?.message??i.message??i.subject,o.fullMessage))]));
        if(o.full)for(const i of rows){
            output('  '+i.filename+(i.revision?' @ '+i.revision:'')+(i.session?' ('+i.session+')':'')+'\n');
            if(i.reason)output('  Reason: '+i.reason+'\n');
            if(i.batch)output('  Shared check: '+batchLabel(i.batch,i.session??'')+' @ '+i.batch.revision+'\n');
            if(i.failureReport)output('  Failure report: '+i.failureReport+'\n');
            if(i.archive)output('  AI handover ZIP: '+i.archive+'\n');
        }
    }
    const verifiedTargets=new Set(view.links.filter(l=>l.state==='verified').map(l=>l.target.session));
    const links=o.full?view.links:view.links.filter(l=>l.state==='verified'?recent.some(r=>r.session===l.response.session):!verifiedTargets.has(l.target.session)&&
        (view.items.some(i=>i.session===l.target.session||i.session===l.response.session||i.filename===l.response.filename)||!l.response.session));
    if(links.length)output('\nResolution deliveries\n'+resolutionTable(links));
    if(visibleRecovered.length)output('\nRecently recovered\n'+historyTable([['#','PATCH FILE','COMMIT MESSAGE','RESULT','FAILED SESSION','VERIFIED SESSION','REVISION'],...visibleRecovered.flatMap(r=>messageRows([String(r.patch.number),r.patch.filename,recoveryStatus(r),r.failureSession,r.proof.session??'—',r.proof.revision],2,r.patch.message??r.patch.subject,o.fullMessage)) ]));
    if(visibleRecent.length)output('\nRecently verified\n'+historyTable([['#','TASK','PATCH FILE','COMMIT MESSAGE','COMMIT'],...visibleRecent.flatMap(r=>messageRows([
        String(r.number),r.manifest?.thread.title??'—',r.filename,r.revision?.slice(0,12)??'—'],3,r.message??r.subject,o.fullMessage))]));
}
const resolutionTable=(links:readonly ResolutionLink[])=>historyTable([['RESOLVES','RESPONSE','STATUS','TASK'],...links.map(l=>[
    '#'+l.target.number+' '+l.target.key,(l.response.number?'#'+l.response.number+' ':'')+l.response.filename,l.state,l.response.manifest.thread.title
])]);
export function presentThreads(view:AttentionView,o:StatusOptions,output:Output){
    const existing=new Map(view.threads.map(t=>[t.id,{...t,state:t.state as string}]));
    for(const i of view.items)if(i.thread&&!existing.has(i.thread))existing.set(i.thread,{id:i.thread,title:i.title??i.thread,state:'incoming'});
    const rows=[...existing.values()].map(t=>{
        const items=view.items.filter(i=>i.thread===t.id&&!isIgnored(i));
        return {...t,attention:items,summary:items.length?items.map(i=>i.state).filter((x,i,a)=>a.indexOf(x)===i).join(', '):
            t.state==='closed'?'closed':t.revision?'no outstanding deliveries':'no deliveries yet'};
    }).filter(t=>o.all||t.state!=='closed'||t.attention.length).sort((a,b)=>Number(!!b.attention.length)-Number(!!a.attention.length)||a.id.localeCompare(b.id));
    if(o.json){output(JSON.stringify(rows.map(r=>({...r,attention:r.attention.map(attentionItemJson)})),null,2)+'\n');return;}
    if(!rows.length){output('No development threads\n');return;}
    output(historyTable([['THREAD','TITLE','STATE','LAST DELIVERY','REVISION','ATTENTION'],...rows.map(t=>[
        t.id,t.title,t.state,t.deliveryFile??'—',t.revision?.slice(0,12)??'—',t.summary])]));
    for(const t of rows)for(const i of t.attention){
        output('  '+t.id+': '+i.filename+(i.session?' ('+i.session+')':'')+(i.archive?' → '+i.archive:'')+'\n');
    }
}
export async function presentTaskStatus(view:AttentionView,pattern:string|undefined,o:StatusOptions,output:Output){
    const tasks=new Map(view.threads.map(t=>[t.id,t.title]));
    for(const row of view.history)if(row.manifest&&!tasks.has(row.manifest.thread.id))tasks.set(row.manifest.thread.id,row.manifest.thread.title);
    for(const row of view.items)if(row.thread&&!tasks.has(row.thread))tasks.set(row.thread,row.title??row.thread);
    const latest=view.history.find(r=>r.manifest&&r.session.endsWith('-patch-receive'));
    let selected:string[];
    if(pattern!==undefined){
        let regex:RegExp;try{regex=new RegExp(pattern,'i');}catch{throw Error('Invalid task regular expression: '+pattern);}
        selected=[...tasks].filter(([id,title])=>regex.test(id)||regex.test(title)).map(([id])=>id);
    }else selected=[...tasks.keys()].filter(id=>o.all||view.threads.find(t=>t.id===id)?.state!=='closed'||view.items.some(i=>i.thread===id&&!isIgnored(i)));
    if(pattern!==undefined&&!selected.length){output('No matching development tasks.\n');return;}
    // Retain most recent task first in the structured/detail history.
    if(latest?.manifest&&selected.includes(latest.manifest.thread.id))selected=[latest.manifest.thread.id,...selected.filter(id=>id!==latest.manifest!.thread.id)];

    const rows=selected.map(id=>{
        const keys=new Set(view.history.filter(r=>r.manifest?.thread.id===id).map(r=>r.key));
        const history=view.history.filter(r=>keys.has(r.key));
        return {id,title:tasks.get(id)??id,history,attention:view.items.filter(i=>i.thread===id),resolutions:view.resolutions.filter(r=>r.task===id),links:view.links.filter(l=>l.target.key.startsWith(id+'/')||l.response.manifest.thread.id===id||view.resolutions.some(r=>r.task===id&&r.targetSession===l.target.session))};
    });
    if(pattern===undefined&&!o.full){
        const recovered=(await recentRecoveries(view.history,view.evidence,view.links,view.revision,view.ancestor,view.history.length,view.normalised)).filter(r=>!view.items.some(i=>i.key===r.patch.key&&(!!i.correction||i.failureIds?.length&&canResolve(i))));
        const overview=taskOverview(rows.map(r=>({...r,thread:view.threads.find(t=>t.id===r.id),lastDelivery:view.threadDeliveries.get(r.id)})),attentionActions(view.items,view.links,view.history),view.plan,recovered);
        const head={project:view.project,revision:view.revision,check:view.check,session:view.session,dirty:view.dirty,headMoved:view.headMoved,
            lastReceipt:latest?.manifest?{number:latest.number,task:tasks.get(latest.manifest.thread.id)??latest.manifest.thread.title,change:latest.manifest.change.id}:undefined};
        if(o.json){output(JSON.stringify({head,overview,recovered:recovered.slice(0,5),tasks:rows.map(r=>({...r,attention:r.attention.map(attentionItemJson)}))},null,2)+'\n');return;}
        output(formatTaskOverview(head,overview,recovered,o.fullMessage));return;
    }
    if(o.json){output(JSON.stringify({tasks:rows.map(r=>({...r,attention:r.attention.map(attentionItemJson)}))},null,2)+'\n');return;}
    if(!rows.length){output('No active development tasks.\n');return;}
    for(const t of rows){
        output('\nTask: '+t.title+' ('+t.id+')\n');
        if(t.attention.length)output(historyTable([['#','PATCH FILE','COMMIT MESSAGE','STATUS','NEXT ACTION'],...t.attention.flatMap(i=>messageRows([
            String(i.number??'—'),i.filename,isIgnored(i)?'ignored — '+i.state:i.responses?.length?i.state+' — '+resolutionSummary(i.responses):isRequested(i)?'resolution requested — '+i.state:i.state,isIgnored(i)?'—':nextAction(i)],2,t.history.find(r=>r.session===i.session)?.message??i.subject,o.fullMessage))]));
        if(t.history.length)output('\nDelivery history\n'+historyTable([['#','ATTEMPT','PATCH FILE','COMMIT MESSAGE','RESULT','COMMIT','SESSION'],...t.history.flatMap(r=>messageRows([
            String(r.number),String(r.manifest?.change.attempt??'—'),r.filename,r.state+(r.batch?' ('+batchLabel(r.batch,r.session)+')':''),r.revision?.slice(0,12)??'—',r.session],3,r.message??r.subject,o.fullMessage))]));
        else output('No recorded deliveries.\n');
        if(t.resolutions.length)output('\nResolution history\n'+historyTable([['#','PATCH','RESULT','SESSION'],...t.resolutions.map(r=>[
            String(r.number),r.filename,r.noChange?'no change — '+r.noChange.reason:r.ignored?'ignored':r.copied?'clipboard prepared':'requested — clipboard not confirmed',r.session])]));
        if(t.links.length)output('\nResolution deliveries\n'+resolutionTable(t.links));
    }
}
