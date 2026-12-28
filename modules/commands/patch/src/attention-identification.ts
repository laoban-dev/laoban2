import type {CorrectionAssessment} from './planner/corrections';
import type {ResolutionPlan} from './planner/resolution-planner';
import type {AttentionItem} from './index';
import type {TaskPatch,ResolutionActivity,ResolutionLink} from './task-activity';
import type {InvestigationFact} from './evidence/contract';
import {attentionKey} from './attention-identity';
import {scopeKey,activityReceipts} from './planner/investigation-evidence';

// Enrich freshly projected items from exact recorded identities. Never use
// acceptance of a prior attempt or check as acceptance of a new observation.
export function identifyAttention(items:readonly AttentionItem[],history:readonly TaskPatch[],resolutions:readonly ResolutionActivity[],plan?:ResolutionPlan){
    const identify=activityReceipts.identify(resolutions);
    const assessments=new Map(plan?.investigationAssessments.map(a=>[scopeKey(a.scope),a.assessment]));
    const original=(fact:InvestigationFact|undefined)=>fact&&resolutions.find(r=>r.session===fact.session&&
        r.targetSession===fact.targetSession&&r.key===fact.key&&r.number===fact.number);
    for(const i of items){
        const key=i.thread&&i.change?i.thread+'/'+i.change:undefined;
        const row=i.inspectSession&&!i.thread?undefined:history.find(r=>r.session===(i.deliverySession??i.session))??history.find(r=>key&&r.key===key)??history.find(r=>i.revision&&r.revision===i.revision);
        if(row){
            i.number=row.number;i.key=row.key;if(!i.checkedRevision)i.batch??=row.batch;
            const delivery=row.manifest?row:history.find(p=>p.manifest&&p.key===row.key&&p.revision===row.revision)??row;
            if(i.state!=='present'||i.session)i.deliverySession??=delivery.session;
            if(i.filename==='laoban check'&&!i.inspectSession)i.filename=delivery.filename;
        }
        const scope={targetSession:i.session,key:i.key,number:i.number,
            checkedRevision:i.checkedRevision??i.revision,failureIds:i.failureIds};
        const retained=assessments.get(scopeKey(scope));
        i.investigationResult=retained?{state:retained.state,ignored:original(retained.ignored),
            request:original(retained.request),noChange:original(retained.noChange),unconfirmed:original(retained.unconfirmed)}:identify(scope);
    }
}

/** Apply verified links without hiding failures merely because a response
 * exists. The planner owns proof; this is the shared attention projection. */
export function resolveAttention(items:readonly AttentionItem[],history:readonly TaskPatch[],links:readonly ResolutionLink[],plan:ResolutionPlan|undefined):{links:readonly ResolutionLink[];outstanding:AttentionItem[]}{
    for(const i of items){
        const targets=(c:CorrectionAssessment)=>c.target.session===i.session&&c.target.key===i.key&&c.target.number===i.number;
        const corrections=plan?.corrections.filter(targets)??[];
        // An integrated answer must not hide another open scope of the same
        // delivery/session. The planner has already removed answered identities.
        const openScope=!!i.failureIds?.length&&corrections.length>0;
        const pending=plan?.pendingCorrections.find(targets);
        i.responses=links.filter(l=>l.target.session===i.session&&l.target.key===i.key&&
            (!openScope||!corrections.some(c=>c.response.session===l.response.session))&&
            (!pending||l.state!=='verified'));
        i.correction=openScope?undefined:pending??corrections[0];
    }
    // Only explicit, verified corrective deliveries close historical failures.
    // A received or failed correction must never conceal an unresolved conflict.
    const order=new Map(history.map((p,index)=>[p.session,index] as const));
    const rank=(i:AttentionItem)=>order.get(i.deliverySession??i.session??'')??Number.MAX_SAFE_INTEGER;
    const outstanding=items.filter(i=>!i.responses?.some(l=>l.state==='verified')).sort((a,b)=>rank(a)-rank(b));
    return {links,outstanding};
}

const sameResponse=(i:AttentionItem,l:ResolutionLink)=>{
    const r=l.response,m=r.manifest;
    return i.thread===m.thread.id&&i.change===m.change.id&&i.attempt===m.change.attempt&&
        (r.session?i.session===r.session||!!r.revision&&i.revision===r.revision:!i.session&&i.filename===r.filename);
};
const linkIdentity=(l:ResolutionLink)=>JSON.stringify([l.target.session,l.target.key,l.target.number,
    l.response.manifest.thread.id,l.response.manifest.change.id,l.response.manifest.change.attempt,
    l.response.session,l.response.revision,l.response.filename,l.state]);
const sameTarget=(i:AttentionItem,l:ResolutionLink)=>i.session===l.target.session&&i.key===l.target.key&&i.number===l.target.number&&
    (!i.responses||i.responses.some(r=>linkIdentity(r)===linkIdentity(l)));
// Fold received answers into the response row without erasing the evidence.
export function identifyResponseLinks(items:readonly AttentionItem[],links:readonly ResolutionLink[]){
    const linked=links.flatMap(l=>{
        if(!l.state.startsWith('received — '))return [];
        const response=items.find(i=>sameResponse(i,l)&&i.investigationResult?.state!=='ignored');
        return response?[{link:l,response,target:items.find(i=>sameTarget(i,l))}]:[];
    });
    const covered=new Set(linked.flatMap(({response,target})=>target&&attentionKey(target)!==attentionKey(response)?[target]:[]));
    return {linked,covered,coveredKeys:new Set([...covered].map(attentionKey))};
}
