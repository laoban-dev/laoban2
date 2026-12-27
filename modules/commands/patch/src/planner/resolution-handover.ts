import type {AttentionItem} from '../index';
import type {ResolutionActivity,ResolutionResult} from '../task-activity';
import type {ResolutionPlan} from './resolution-planner';
import {describeFailure} from './format-plan';
import {deliveryCommitDetails} from '../delivery/commit-trailers';
import type {IntegrationFact} from '../evidence/contract';
import {nonblank} from '../delivery/validation';

/** The planner supplies the diagnosis scope; this projection never attributes
 * blame or fetches another Git history. Full authored messages provide context. */
export function resolutionContext(item:AttentionItem,plan:ResolutionPlan|undefined,commits:ReadonlyMap<string,string>,integrations:readonly IntegrationFact[]=[]):string{
    if(!plan||!item.failureIds?.length)return '';
    const selected=plan.failures.filter(f=>item.failureIds!.includes(f.failure.id)&&f.observedSessions.includes(item.session??''));
    if(!selected.length)return '';
    const revisions=new Set(selected.filter(f=>f.lastKnownGood.length).flatMap(f=>[...f.candidates.map(c=>c.revision),...f.otherRevisions]));
    const unrelated=plan.failures.filter(f=>!selected.includes(f)&&f.actionability!=='ignored'&&
        (f.observedSessions.includes(item.session??'')||f.observedAt.includes(plan.head)));
    const lines=['Investigation scope (candidate, not established cause):'];
    for(const f of selected){
        lines.push('- '+describeFailure(f)+' ['+f.failure.id+']',
            '  Confidence: '+f.confidence+'; last comparable pass: '+(f.lastKnownGood.join(', ')||'unknown'),
            '  First observed: '+f.firstObserved.join(', '),
            '  Candidates: '+(f.lastKnownGood.length?f.candidates.map(c=>'#'+c.number+' '+c.key).join(', ')||'unknown':'unbounded — no comparable pass'));
        const contribution=integrations.find(i=>i.key===item.key&&i.session===(item.deliverySession??item.session));
        if(contribution)lines.push('  Recorded affected modules: '+(contribution.affected.kind==='known'?contribution.affected.value.join(', ')||'(none)':'unknown'));
    }
    if(unrelated.length)lines.push('Other outstanding failures — not commissioned by this request:',...unrelated.map(f=>'- '+describeFailure(f)+
        (f.candidates.length?' (candidates '+f.candidates.map(c=>'#'+c.number+' '+c.key).join(', ')+')':'')));
    if(revisions.size)lines.push('Intervening changes (context, not assignments of blame):',...[...revisions].sort().map(revision=>{
        const raw=commits.get(revision);
        const candidate=selected.flatMap(f=>f.candidates).find(c=>c.revision===revision);
        const other=integrations.find(c=>c.revision===revision);
        return revision+(candidate?' — #'+candidate.number+' '+candidate.key:other?' — other delivery #'+other.number+' '+other.key:' — other change')+'\n'+
            (raw?deliveryCommitDetails(raw)?.message??raw:'Commit message unavailable');
    }));
    return lines.join('\n')+'\n';
}

/** Record only the exact copied request, not a guess based on today's HEAD.
 * Repeating a receipt is refused rather than creating duplicate evidence. */
export function noChangeResult(requests:readonly ResolutionActivity[],session:string,reason:unknown):ResolutionResult{
    if(!nonblank(reason))throw Error('Supply --reason explaining the investigation evidence.');
    const request=requests.find(r=>r.session===session&&r.copied&&!r.ignored);
    if(!request?.sourceRevision||!request.checkedRevision||!request.failureIds?.length)
        throw Error('No scoped resolution request with a recorded source revision: '+session);
    if(requests.some(r=>r.noChange?.requestSession===session))throw Error('No-change investigation already recorded for '+session);
    const {session:_session,started:_started,completed:_completed,...identity}=request;
    return {...identity,copied:false,archive:undefined,failureReport:undefined,noChange:{requestSession:session,reason:reason.trim()}};
}
