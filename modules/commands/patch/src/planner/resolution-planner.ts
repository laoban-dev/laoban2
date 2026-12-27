import type {PlannerEvidence,IntegrationFact,VerificationFact,FailureIdentity,AdmissionFact,InvestigationFact,DeliveryIdentity} from '../evidence/contract';
import type {RevisionHistory} from './history';
import {revisionAncestry} from './history';
import {outstandingFailures,priorPasses,firstOccurrences} from './failures';
import type {FailureOccurrence} from './failures';
import {ignoredDeliveries,ignoredVerification,outstandingRebases,unverifiedDeliveries,latestVerificationByRevision} from './delivery-attention';
import type {UnverifiedDelivery} from './delivery-attention';
import {assessCorrections,pendingCorrections} from './corrections';
import type {CorrectionAssessment} from './corrections';

export interface FailureAttention {
    readonly failure:FailureIdentity;
    readonly firstObserved:readonly string[];
    readonly observedAt:readonly string[];
    readonly observedSessions:readonly string[];
    readonly lastKnownGood:readonly string[];
    readonly candidates:readonly (DeliveryIdentity&{readonly revision:string})[];
    readonly actionability:'investigate'|'insufficient-evidence'|'ignored';
    readonly confidence:'strong-lead'|'plausible'|'ambiguous';
    readonly otherRevisions:readonly string[];
    readonly investigations:readonly InvestigationFact[];
}
export interface ResolutionPlan {
    readonly head:string;
    readonly headVerification:'passed'|'failed'|'partial'|'pending'|'inconclusive'|'unverified';
    readonly headSession?:string;
    readonly outstandingChecks:readonly VerificationFact[];
    readonly verified:readonly (DeliveryIdentity&{readonly revision:string})[];
    readonly failures:readonly FailureAttention[];
    readonly corrections:readonly CorrectionAssessment[];
    readonly rebases:readonly AdmissionFact[];
    readonly ignoredRebases:readonly AdmissionFact[];
    readonly unverified:readonly UnverifiedDelivery[];
    readonly historicalSessions:readonly string[];
    readonly recommended:readonly {readonly action:'rebase'|'investigate'|'retry'|'wait'|'inspect';readonly reference:string}[];
}
const sorted=(x:Iterable<string>)=>[...new Set(x)].sort();
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
type Ancestry=ReturnType<typeof revisionAncestry>;
const knownGraph=(i:IntegrationFact)=>i.beforeGraph.kind==='known'&&i.afterGraph.kind==='known'&&
    JSON.stringify(i.beforeGraph.value)===JSON.stringify(i.afterGraph.value);
function candidatesFor(origin:FailureOccurrence,verification:readonly VerificationFact[],integrations:readonly IntegrationFact[],ancestry:Ancestry,complete:boolean){
    const passes=priorPasses(origin,verification,ancestry);
    const inInterval=(revision:string)=>ancestry.contains(revision,origin.observation.revision)&&
        (!passes.length||!passes.every(p=>ancestry.contains(revision,p.revision)));
    const interval=integrations.filter(i=>inInterval(i.revision));
    const knownRevisions=new Set(interval.map(i=>i.revision));
    const otherRevisions=[...ancestry.ancestors(origin.observation.revision)].filter(r=>inInterval(r)&&!knownRevisions.has(r));
    // Unknown intervening commits or graph mutations can change a previous
    // candidate's consumers. Widen rather than falsely exclude that candidate.
    const ambiguous=!complete||!passes.length||passes.length>1||otherRevisions.length>0||
        interval.some(i=>i.affected.kind==='missing'||!knownGraph(i));
    const module=origin.failure.module;
    const candidates=interval.filter(i=>ambiguous||module===null||i.affected.kind==='missing'||i.affected.value.includes(module));
    return {passes,candidates,otherRevisions:[...otherRevisions,...interval.filter(i=>!candidates.includes(i)).map(i=>i.revision)],ambiguous};
}
function failureAttention(group:readonly FailureOccurrence[],verification:readonly VerificationFact[],integrations:readonly IntegrationFact[],investigations:readonly InvestigationFact[],ancestry:Ancestry,complete:boolean):FailureAttention{
    const ordered=[...group].sort((a,b)=>cmp(a.observation.session,b.observation.session));
    const origins=firstOccurrences(ordered,ancestry);
    const failure=ordered[0]!.failure;
    // A session-specific fallback describes missing diagnostic evidence, not a
    // comparable symptom. Do not manufacture a historical blame interval for it.
    const analyses=failure.stable&&failure.module!==null?origins.map(f=>candidatesFor(f,verification,integrations,ancestry,complete)):[];
    const candidates=[...new Map(analyses.flatMap(a=>a.candidates).map(i=>[i.revision,i])).values()].sort((a,b)=>a.number-b.number||cmp(a.revision,b.revision));
    const sessions=new Set(ordered.map(f=>f.observation.session));
    const ignored=ignoredDeliveries(investigations);
    const accepted=ordered.every(f=>ignoredVerification(f.observation,integrations,ignored));
    const actionable=failure.module!==null&&!analyses.some(a=>a.ambiguous)&&analyses.some(a=>a.passes.length>0&&a.candidates.some(i=>i.affected.kind==='known'&&i.affected.value.some(m=>m===failure.module)));
    return {failure,actionability:accepted?'ignored':actionable?'investigate':'insufficient-evidence',firstObserved:sorted(origins.map(o=>o.observation.revision)),observedAt:sorted(ordered.map(o=>o.observation.revision)),
        observedSessions:sorted(sessions),lastKnownGood:sorted(analyses.flatMap(a=>a.passes.map(p=>p.revision))),
        candidates:candidates.map(({key,number,revision,session,task})=>({key,number,revision,session,...(task?{task}:{})})),
        confidence:!failure.stable||failure.module===null||analyses.some(a=>a.ambiguous)||!candidates.length?'ambiguous':candidates.length===1?'strong-lead':'plausible',
        otherRevisions:sorted(analyses.flatMap(a=>a.otherRevisions)),
        investigations:investigations.filter(i=>(!i.failureIds||i.failureIds.includes(failure.id))&&(sessions.has(i.targetSession)||candidates.some(c=>c.session===i.targetSession&&c.key===i.key&&c.number===i.number))).sort((a,b)=>cmp(a.session,b.session))};
}
/** Pure, deterministic interpretation. The caller acquires Git/session facts.
 * Recommendations are data; no request, receipt, check or Git action is made. */
export function planResolution(evidence:PlannerEvidence,history:RevisionHistory):ResolutionPlan{
    const ancestry=revisionAncestry(history),reachable=ancestry.ancestors(history.head);
    const verification=evidence.verification.filter(v=>reachable.has(v.revision));
    const integrations=evidence.integrations.filter(i=>reachable.has(i.revision));
    const open=outstandingFailures(verification,ancestry);
    const corrections=assessCorrections(integrations,verification,evidence.investigations,ancestry);
    // A correction covers the original still-open symptom and inherited
    // observations on its pre-correction ancestry. A recurrence after a
    // compatible pass or at/after the response revision is new evidence.
    const answered=new Set(corrections.flatMap(c=>c.failureIds.flatMap(id=>{
        const original=open.find(f=>f.observation.session===c.failureSession&&f.failure.id===id);
        return original?open.filter(f=>f.failure.id===id&&f.observation.revision!==c.response.revision&&
            ancestry.contains(original.observation.revision,f.observation.revision)&&
            ancestry.contains(f.observation.revision,c.response.revision)).map(f=>JSON.stringify([f.observation.session,id])):[];
    })));
    const groups=new Map<string,FailureOccurrence[]>();
    for(const f of open){
        if(answered.has(JSON.stringify([f.observation.session,f.failure.id])))continue;
        const group=groups.get(f.failure.id)??[];group.push(f);groups.set(f.failure.id,group);
    }
    const failures=[...groups].sort(([a],[b])=>cmp(a,b)).map(([,group])=>
        failureAttention(group,verification,integrations,evidence.investigations,ancestry,history.complete));
    const rebaseAttention=outstandingRebases(evidence.admissions,ancestry,history.head);
    const ignored=ignoredDeliveries(evidence.investigations);
    const rebases=rebaseAttention.filter(r=>!ignored(r)),ignoredRebases=rebaseAttention.filter(ignored);
    const unverified=unverifiedDeliveries(integrations,verification,ancestry);
    const byRevision=latestVerificationByRevision(verification);
    const current=byRevision.get(history.head);
    const headVerification:ResolutionPlan['headVerification']=current?.outcome==='passed'&&!current.wholeProject?'partial':current?.outcome??'unverified';
    const passes=[...byRevision.values()].filter(v=>v.outcome==='passed'&&v.wholeProject);
    const wholePass=(revision:string)=>passes.some(v=>ancestry.contains(revision,v.revision));
    const openSessions=new Set(open.filter(f=>!answered.has(JSON.stringify([f.observation.session,f.failure.id]))).map(f=>f.observation.session));
    for(const c of pendingCorrections(corrections))openSessions.add(c.failureSession);
    const outstandingChecks=[...verification].filter(v=>v.outcome==='failed'?openSessions.has(v.session):
        v===byRevision.get(v.revision)&&v.outcome!=='passed'&&!wholePass(v.revision))
        .sort((a,b)=>cmp(b.completed??'',a.completed??'')||cmp(b.session,a.session));
    // A whole-project pass under a different definition is not recovery of a
    // known failure on the delivery or its shared check.
    const unresolvedDefinitions=open.filter(f=>f.failure.definition!==undefined);
    const verified=integrations.filter(i=>wholePass(i.revision)&&!unresolvedDefinitions.some(f=>
        f.observation.revision===i.revision||f.observation.batch?.members.some(m=>m.revision===i.revision&&m.session===i.session))).map(({session,key,number,task,revision})=>({session,key,number,revision,...(task?{task}:{})}))
        .sort((a,b)=>cmp(b.session,a.session)||a.number-b.number);
    const recommended:ResolutionPlan['recommended'][number][]=[
        ...rebases.map(r=>({action:'rebase' as const,reference:r.session})),
        ...failures.filter(f=>f.actionability==='investigate').map(f=>({action:'investigate' as const,reference:f.failure.id})),
        ...(headVerification==='pending'?[{action:'wait' as const,reference:history.head}]:
            ['inconclusive','partial','unverified'].includes(headVerification)?[{action:'retry' as const,reference:history.head}]:
                headVerification==='failed'&&failures.some(f=>f.actionability==='insufficient-evidence')?[{action:'inspect' as const,reference:history.head}]:[])
    ];
    return {head:history.head,headVerification,...(current?{headSession:current.session}:{}),outstandingChecks,verified,failures,corrections,rebases,ignoredRebases,unverified,recommended,
        historicalSessions:sorted(evidence.verification.filter(v=>!reachable.has(v.revision)).map(v=>v.session))};
}
