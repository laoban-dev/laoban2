import {resolutionQueue} from './attention-selection';
import {isIgnored,isRequested,attentionItemJson} from './attention-receipts';
import type {Output} from '@laoban/observability';
import {historyTable} from '@laoban/command-history';
import {formatAttentionActions,actionHeadings,itemTask,formatNextAction,statusLabel,receiptStatus} from './attention-actions';
import {resolutionSummary} from './task-activity';
import type {ResolutionLink} from './task-activity';
import {recoveryStatus} from './recent-recoveries';
import {describeFailure} from './planner/format-plan';
import {formatOverview,formatTaskOverview,messageRows,compactPatchName} from './task-overview';
import {batchLabel} from './delivery/verification-batch';
import type {projectPatchStatus,projectThreads,projectTaskStatus} from './status-model';
import {receiptGroups} from './status-model';
import type {ResolutionDecision} from './attention-selection';
import type {Recovery} from './recent-recoveries';
import type {projectTaskOverview} from './task-overview-model';
import {formatRecommendation} from './resolution-recommendation';

export interface StatusOptions {json?:boolean;all?:boolean;full?:boolean;fullMessage?:boolean}

export function patchStatusJson(model:ReturnType<typeof projectPatchStatus>){
    const {view,decision,outcomes,history,next,recent,visibleRecovered}=model;
    return {...view,items:view.items.map(attentionItemJson),resolutionQueue:resolutionQueue(decision),recommendedAction:next,recent,recovered:visibleRecovered,actions:formatAttentionActions(outcomes,history)};
}
export function renderPatchStatus(model:ReturnType<typeof projectPatchStatus>,o:StatusOptions,output:Output){
    const {view,history,decision,outcomes,recent,visibleRecovered,visibleRecent,fullGroups,failedScopes,failureSession,next}=model;
    if(o.json){output(JSON.stringify(patchStatusJson(model),null,2)+'\n');return;}
    output('HEAD '+view.revision.slice(0,12)+' — '+view.check.toUpperCase()+(view.dirty?' (working tree dirty)':view.headMoved?' (HEAD moved)':'')+'\n');
    if(view.check==='failed'&&next)output(formatRecommendation(next));
    if(!o.full){
        if(failureSession){
            for(const f of failedScopes)
                output('Failed scope: '+describeFailure(f)+'\n');
            output('Failure report: laoban admin log --failure --session '+failureSession+' --clip\n');
        }
        const actions=formatAttentionActions(receiptGroups(outcomes),history,item=>receiptStatus(item,statusLabel(item)));
        const groups=Object.entries(actions).filter(([stage])=>stage!=='ignored') as [Exclude<keyof typeof actions,'ignored'>,typeof actions.incoming][];
        if(!groups.some(([,rows])=>rows.length))output('No outstanding deliveries\n');
        for(const [stage,rows] of groups){
            if(!rows.length)continue;
            output('\n'+(stage==='incoming'?'Not received':actionHeadings[stage])+'\n');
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
    for(const {title,rows:details} of fullGroups){
        const rows=details.map(d=>d.item);
        if(!rows.length)continue;
        output('\n'+title+'\n');
        output(historyTable([['PATCH FILE','#','TASK','COMMIT MESSAGE','STATUS','NEXT ACTION'],...details.flatMap(({item:i,action})=>messageRows([
            i.filename,String(i.number??'—'),itemTask(i),receiptStatus(i,i.state)+(i.responses?.length?' — '+resolutionSummary(i.responses):''),formatNextAction(action)],3,history.find(p=>p.session===(i.deliverySession??i.session))?.message??i.message??i.subject,o.fullMessage))]));
        if(o.full)for(const i of rows){
            output('  '+i.filename+(i.revision?' @ '+i.revision:'')+(i.session?' ('+i.session+')':'')+'\n');
            if(i.reason)output('  Reason: '+i.reason+'\n');
            if(i.batch)output('  Shared check: '+batchLabel(i.batch,i.session??'')+' @ '+i.batch.revision+'\n');
            if(i.failureReport)output('  Failure report: '+i.failureReport+'\n');
            if(i.archive)output('  AI handover ZIP: '+i.archive+'\n');
        }
    }
    const links=view.links;
    if(links.length)output('\nResolution deliveries\n'+resolutionTable(links));
    if(visibleRecovered.length)output('\nRecently recovered\n'+historyTable([['#','PATCH FILE','COMMIT MESSAGE','RESULT','FAILED SESSION','VERIFIED SESSION','REVISION'],...visibleRecovered.flatMap(r=>messageRows([String(r.patch.number),r.patch.filename,recoveryStatus(r),r.failureSession,r.proof.session??'—',r.proof.revision],2,r.patch.message??r.patch.subject,o.fullMessage)) ]));
    if(visibleRecent.length)output('\nRecently verified\n'+historyTable([['#','TASK','PATCH FILE','COMMIT MESSAGE','COMMIT'],...visibleRecent.flatMap(r=>messageRows([
        String(r.number),r.manifest?.thread.title??'—',r.filename,r.revision?.slice(0,12)??'—'],3,r.message??r.subject,o.fullMessage))]));
}
const resolutionTable=(links:readonly ResolutionLink[])=>historyTable([['RESOLVES','RESPONSE','STATUS','TASK'],...links.map(l=>[
    '#'+l.target.number+' '+l.target.key,(l.response.number?'#'+l.response.number+' ':'')+l.response.filename,l.state,l.response.manifest.thread.title
])]);
export function renderThreads(rows:ReturnType<typeof projectThreads>,o:StatusOptions,output:Output){
    if(o.json){output(JSON.stringify(rows.map(r=>({...r,attention:r.attention.map(attentionItemJson)})),null,2)+'\n');return;}
    if(!rows.length){output('No development threads\n');return;}
    output(historyTable([['THREAD','TITLE','STATE','LAST DELIVERY','REVISION','ATTENTION'],...rows.map(t=>[
        t.id,t.title,t.state,t.deliveryFile??'—',t.revision?.slice(0,12)??'—',t.summary])]));
    for(const t of rows)for(const i of t.attention){
        output('  '+t.id+': '+i.filename+(i.session?' ('+i.session+')':'')+(i.archive?' → '+i.archive:'')+'\n');
    }
}
export function taskStatusJson(model:ReturnType<typeof projectTaskStatus>,overview:ReturnType<typeof projectTaskOverview>,recovered:readonly Recovery[],decision:ResolutionDecision){
    return {head:model.head,overview:formatOverview(overview),resolutionQueue:resolutionQueue(decision),recommendedAction:model.next,recovered:recovered.slice(0,5),tasks:model.rows.map(r=>({...r,attention:r.attention.map(attentionItemJson)}))};
}
export function renderTaskStatus(model:ReturnType<typeof projectTaskStatus>,overview:ReturnType<typeof projectTaskOverview>|undefined,recovered:readonly Recovery[],decision:ResolutionDecision,pattern:string|undefined,o:StatusOptions,output:Output){
    const {rows,head,details,next}=model;
    if(pattern!==undefined&&!rows.length){output('No matching development tasks.\n');return;}
    if(overview){
        if(o.json){output(JSON.stringify(taskStatusJson(model,overview,recovered,decision),null,2)+'\n');return;}
        output(formatTaskOverview(head,formatOverview(overview,true),recovered,o.fullMessage,head.check==='failed'?formatRecommendation(next):''));return;
    }
    if(o.json){output(JSON.stringify({recommendedAction:next,tasks:rows.map(r=>({...r,attention:r.attention.map(attentionItemJson)}))},null,2)+'\n');return;}
    if(head.check==='failed'&&next)output(formatRecommendation(next));
    if(!rows.length){output('No active development tasks.\n');return;}
    for(const t of details){
        output('\nTask: '+t.title+' ('+t.id+')\n');
        if(t.attention.length)output(historyTable([['#','PATCH FILE','COMMIT MESSAGE','STATUS','NEXT ACTION'],...t.actions.flatMap(({item:i,action})=>messageRows([
            String(i.number??'—'),i.filename,isIgnored(i)?'ignored — '+i.state:i.responses?.length?receiptStatus(i,i.state)+' — '+resolutionSummary(i.responses):isRequested(i)?'resolution requested — '+receiptStatus(i,i.state):receiptStatus(i,i.state),formatNextAction(action)],2,t.history.find(r=>r.session===i.session)?.message??i.subject,o.fullMessage))]));
        if(t.history.length)output('\nDelivery history\n'+historyTable([['#','ATTEMPT','PATCH FILE','COMMIT MESSAGE','RESULT','COMMIT','SESSION'],...t.history.flatMap(r=>messageRows([
            String(r.number),String(r.manifest?.change.attempt??'—'),r.filename,r.state+(r.batch?' ('+batchLabel(r.batch,r.session)+')':''),r.revision?.slice(0,12)??'—',r.session],3,r.message??r.subject,o.fullMessage))]));
        else output('No recorded deliveries.\n');
        if(t.resolutions.length)output('\nResolution history\n'+historyTable([['#','PATCH','RESULT','SESSION'],...t.resolutions.map(r=>[
            String(r.number),r.filename,r.noChange?'no change — '+r.noChange.reason:r.ignored?'ignored':r.copied?'clipboard prepared':'requested — clipboard not confirmed',r.session])]));
        if(t.links.length)output('\nResolution deliveries\n'+resolutionTable(t.links));
    }
}
