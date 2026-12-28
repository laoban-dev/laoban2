import {failureKey} from '../evidence/failure-identity';
import type {AttentionItem} from '../index';
import type {Verification} from '../attention';
import type {TaskPatch} from '../task-activity';
import type {ResolutionPlan,FailureAttention} from './resolution-planner';
import {describeFailure} from './format-plan';

/** A check (standalone, direct or shared) is not a diagnosis. Preserve the observation session,
 * and only offer a delivery for resolution when the planner names it.
 * Existing explicit correction relationships remain visible. */
export function checkAttention(check:Verification,plan:ResolutionPlan|undefined,history:readonly TaskPatch[]):AttentionItem[]{
    const session=check.session;
    if(!session)return [];
    const observed=plan?.failures.filter(f=>f.observedSessions.includes(session))??[];
    // One action per inherited failure group, not one per repeated check.
    const failures=observed.filter(f=>f.actionability!=='ignored'&&f.actionability!=='historical'&&(f.investigationObservation?.session??f.observedSessions[0])===session);
    const candidates=plan?.investigationAssessments.filter(c=>c.session===session)??[];
    const numbers=[...new Set(candidates.map(c=>c.delivery.number))];
    const corrections=(plan?.pendingCorrections??[]).filter(c=>c.failureSession===session);
    const result:AttentionItem[]=[];
    const add=(p:TaskPatch,scope:readonly FailureAttention[])=>{
        if(result.some(i=>i.key===p.key&&i.deliverySession===p.session))return;
        const m=p.manifest;
        if(!m)return;
        result.push({thread:m.thread.id,title:m.thread.title,change:m.change.id,attempt:m.change.attempt,
            filename:p.filename,subject:p.subject,message:p.message,number:p.number,key:p.key,
            state:'check failed',session,deliverySession:p.session,revision:p.revision,checkedRevision:check.revision,
            candidateNumbers:numbers,failureScopes:scope.map(describeFailure),failureIds:scope.map(f=>failureKey(f.failure)),failureReport:check.failureReport,archive:check.archive,reason:'Candidate, not established cause'});
    };
    for(const {delivery:c,failures:scope} of candidates){
        const patch=history.find(p=>p.session===c.session&&p.key===c.key&&p.number===c.number&&p.revision===c.revision);
        if(patch)add(patch,scope);
    }
    for(const correction of corrections){
        const patch=history.find(p=>p.key===correction.target.key&&p.number===correction.target.number&&!!p.manifest);
        if(patch)add(patch,[]);
    }
    // Missing/ambiguous diagnostics must not acquire the last commit's ID.
    if(failures.some(f=>f.actionability==='insufficient-evidence')||result.length<candidates.length||!result.length&&(!plan||failures.length||
        !observed.length&&!plan.corrections.some(c=>c.failureSession===session)&&plan.outstandingChecks.some(v=>v.session===session))){
        result.push({filename:'laoban check',state:'check failed',session,revision:check.revision,inspectSession:session,
            candidateNumbers:[...new Set(failures.flatMap(f=>[...f.candidates,...f.uncertainCandidates].map(c=>c.number)))],
            failureScopes:failures.map(describeFailure),reason:'No reliable delivery attribution'});
    }
    return result;
}

// Compatibility for callers of the original standalone-only projection.
export const standaloneCheckAttention=checkAttention;
