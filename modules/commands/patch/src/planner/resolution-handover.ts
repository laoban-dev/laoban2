import {failureKey} from '../evidence/failure-identity';
import type {AttentionItem} from '../index';
import type {ResolutionActivity,ResolutionResult,ResolutionTarget} from '../task-activity';
import type {ResolutionPlan} from './resolution-planner';
import {describeFailure} from './format-plan';
import {deliveryCommitDetails} from '../delivery/commit-trailers';
import type {IntegrationFact} from '../evidence/contract';
import {nonblank} from '../delivery/validation';

/** The planner supplies the diagnosis scope; this projection never attributes
 * blame or fetches another Git history. Full authored messages provide context. */
export function resolutionContext(item:AttentionItem,plan:ResolutionPlan|undefined,commits:ReadonlyMap<string,string>,integrations:readonly IntegrationFact[]=[],members:readonly AttentionItem[]=[item]):string{
    if(!plan||!members.some(i=>i.failureIds?.length))return '';
    const selected=plan.failures.filter(f=>members.some(i=>i.failureIds?.includes(failureKey(f.failure))&&f.observedSessions.includes(i.session??'')));
    if(!selected.length)return '';
    const revisions=new Set(selected.filter(f=>f.lastKnownGood.length).flatMap(f=>[...f.candidates.map(c=>c.revision),...f.uncertainCandidates.map(c=>c.revision),...f.otherRevisions]));
    const unrelated=plan.failures.filter(f=>!selected.includes(f)&&f.actionability!=='ignored'&&
        (f.observedSessions.includes(item.session??'')||f.observedAt.includes(plan.head)));
    const lines=['Investigation scope (candidate, not established cause):'];
    for(const f of selected){
        lines.push('- '+describeFailure(f)+' ['+failureKey(f.failure)+']',
            '  Confidence: '+f.confidence+'; last green or compatible scope pass: '+(f.lastKnownGood.join(', ')||'unknown'),
            '  First observed: '+f.firstObserved.join(', '),
            '  Recorded module-impact leads: '+(f.candidates.filter(c=>!f.verificationOwners?.some(o=>o.session===c.session)).map(c=>'#'+c.number+' '+c.key).join(', ')||'none'),
            ...(f.verificationOwners?.length?['  Direct check owner (not established cause): '+f.verificationOwners.map(c=>'#'+c.number+' '+c.key).join(', ')]:[]),
            ...(f.uncertainCandidates.length?['  Uncertain deliveries (not commissioned by this evidence): '+f.uncertainCandidates.map(c=>'#'+c.number+' '+c.key+' ('+c.reason+')').join(', ')]:[]),
            ...(f.attributionGaps.length?['  Evidence gaps: '+f.attributionGaps.join(', ')]:[]));
        for(const member of members.filter(i=>i.failureIds?.includes(failureKey(f.failure)))){
            const contribution=integrations.find(i=>i.key===member.key&&i.session===(member.deliverySession??member.session));
            if(contribution)lines.push('  Recorded affected modules'+(members.length>1?' for #'+member.number:'')+': '+(contribution.affected.kind==='known'?contribution.affected.value.join(', ')||'(none)':'unknown'));
        }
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
    const group=requests.filter(r=>r.session===session&&r.copied&&!r.ignored);
    const request=group[0];
    if(!request||group.some(r=>!r.sourceRevision||!r.checkedRevision||!r.failureIds?.length))
        throw Error('No scoped resolution request with a recorded source revision: '+session);
    if(requests.some(r=>r.noChange?.requestSession===session))throw Error('No-change investigation already recorded for '+session);
    const {session:_session,started:_started,completed:_completed,...identity}=request;
    const target=(r:ResolutionActivity):ResolutionTarget=>({targetSession:r.targetSession,key:r.key,number:r.number,task:r.task,title:r.title,
        filename:r.filename,attempt:r.attempt,revision:r.revision,checkedRevision:r.checkedRevision,failureIds:r.failureIds});
    return {...identity,...(group.length>1?{additionalTargets:group.slice(1).map(target)}:{}),copied:false,archive:undefined,failureReport:undefined,noChange:{requestSession:session,reason:reason.trim()}};
}
