import type {AttentionItem} from '../index';
import type {Verification} from '../attention';
import type {TaskPatch} from '../task-activity';
import type {ResolutionPlan} from './resolution-planner';
import {describeFailure} from './format-plan';

/** A standalone check is not a delivery. Preserve the observation session,
 * and only offer a delivery for resolution when the planner names it.
 * Existing explicit correction relationships remain visible. */
export function standaloneCheckAttention(check:Verification,plan:ResolutionPlan|undefined,history:readonly TaskPatch[]):AttentionItem[]{
    const session=check.session;
    if(!session)return [];
    const observed=plan?.failures.filter(f=>f.observedSessions.includes(session))??[];
    // One action per inherited failure group, not one per repeated check.
    const failures=observed.filter(f=>f.actionability!=='ignored'&&f.observedSessions[0]===session);
    const actionable=failures.filter(f=>f.actionability==='investigate');
    const candidates=new Map(actionable.flatMap(f=>f.candidates.map(c=>[c.key,c] as const)));
    const numbers=[...new Set(actionable.flatMap(f=>f.candidates.map(c=>c.number)))];
    const corrections=plan?.corrections.filter(c=>c.failureSession===session&&!c.proof)??[];
    const result:AttentionItem[]=[];
    const add=(p:TaskPatch,scope:readonly string[])=>{
        if(result.some(i=>i.key===p.key))return;
        const m=p.manifest;
        if(!m)return;
        result.push({thread:m.thread.id,title:m.thread.title,change:m.change.id,attempt:m.change.attempt,
            filename:p.filename,subject:p.subject,message:p.message,number:p.number,key:p.key,
            state:'check failed',session,deliverySession:p.session,revision:p.revision,checkedRevision:check.revision,
            candidateNumbers:numbers,failureScopes:scope,reason:'Candidate, not established cause'});
    };
    for(const c of candidates.values()){
        const patch=history.find(p=>p.session===c.session&&p.key===c.key&&p.number===c.number&&p.revision===c.revision);
        if(patch)add(patch,actionable.filter(f=>f.candidates.some(x=>x.key===c.key)).map(describeFailure));
    }
    for(const correction of corrections){
        const patch=history.find(p=>p.key===correction.target.key&&p.number===correction.target.number&&!!p.manifest);
        if(patch)add(patch,[]);
    }
    // Missing/ambiguous diagnostics must not acquire the last commit's ID.
    if(failures.some(f=>f.actionability==='insufficient-evidence')||result.length<candidates.size||!result.length&&(!plan||failures.length||!observed.length&&!plan.corrections.some(c=>c.failureSession===session))){
        result.push({filename:'laoban check',state:'check failed',session,revision:check.revision,inspectSession:session,
            candidateNumbers:[...new Set(failures.flatMap(f=>f.candidates.map(c=>c.number)))],
            failureScopes:failures.map(describeFailure),reason:'No reliable delivery attribution'});
    }
    return result;
}
