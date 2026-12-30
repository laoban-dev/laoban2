import {failureKey,identifyReceiptFailures} from '../evidence/failure-identity';
import type {PlannerEvidence,IntegrationFact,VerificationFact,FailureIdentity,AdmissionFact,InvestigationFact,DeliveryIdentity} from '../evidence/contract';
import type {RevisionHistory} from './history';
import {revisionAncestry} from './history';
import {assessVerification,firstOccurrences,diagnosisFor,withDiagnosticBounds,hasLaterWholePass} from './failures';
import type {FailureOccurrence,VerificationAssessment} from './failures';
import {ignoredDeliveries,ignoredVerification,outstandingRebases,unverifiedDeliveries} from './delivery-attention';
import type {UnverifiedDelivery} from './delivery-attention';
import {assessCorrections,pendingCorrections,unansweredOccurrences} from './corrections';
import type {CorrectionAssessment} from './corrections';
import {deliveryArrival,assessInvestigations,investigationQueue} from './investigation-order';
import {attributeOccurrence,deliveryIdentity,directVerificationOwners} from './module-attribution';
import type {AttributionGap,UncertainCandidate} from './module-attribution';

export interface FailureAttention {
    readonly failure:FailureIdentity;
    readonly firstObserved:readonly string[];
    readonly observedAt:readonly string[];
    readonly observedSessions:readonly string[];
    readonly investigationObservation?:{readonly session:string;readonly revision:string};
    readonly lastKnownGood:readonly string[];
    readonly candidates:readonly (DeliveryIdentity&{readonly revision:string})[];
    readonly verificationOwners?:readonly (DeliveryIdentity&{readonly revision:string})[];
    readonly uncertainCandidates:readonly UncertainCandidate[];
    readonly excludedCandidates:readonly (DeliveryIdentity&{readonly revision:string})[];
    readonly attributionGaps:readonly AttributionGap[];
    readonly actionability:'investigate'|'insufficient-evidence'|'ignored'|'historical';
    readonly confidence:'strong-lead'|'plausible'|'ambiguous';
    readonly otherRevisions:readonly string[];
    readonly investigations:readonly InvestigationFact[];
}
export interface ResolutionPlan {
    readonly head:string;
    readonly headVerification:'passed'|'failed'|'partial'|'pending'|'inconclusive'|'unverified';
    readonly headSession?:string;
    readonly verificationAssessment:VerificationAssessment;
    readonly investigationAssessments:ReturnType<typeof assessInvestigations>;
    readonly outstandingChecks:readonly VerificationFact[];
    readonly verified:readonly (DeliveryIdentity&{readonly revision:string})[];
    readonly failures:readonly FailureAttention[];
    readonly corrections:readonly CorrectionAssessment[];
    readonly pendingCorrections:readonly CorrectionAssessment[];
    readonly investigationQueue:ReturnType<typeof investigationQueue>;
    readonly rebases:readonly AdmissionFact[];
    readonly ignoredRebases:readonly AdmissionFact[];
    readonly unverified:readonly UnverifiedDelivery[];
    readonly historicalSessions:readonly string[];
    readonly recommended:readonly {readonly action:'rebase'|'investigate'|'retry'|'wait'|'inspect';readonly reference:string}[];
}
const sorted=(x:Iterable<string>)=>[...new Set(x)].sort();
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
type Ancestry=ReturnType<typeof revisionAncestry>;
function identifyOrigins(group:readonly FailureOccurrence[],verification:VerificationAssessment,ancestry:Ancestry){
    const ordered=[...group].sort((a,b)=>cmp(a.observation.session,b.observation.session));
    const active=ordered.filter(f=>!hasLaterWholePass(verification)(f));
    return {ordered,active,origins:firstOccurrences(active,ancestry)};
}
type OriginGroup=ReturnType<typeof identifyOrigins>;
function failureAttention(group:OriginGroup,verification:VerificationAssessment,integrations:readonly IntegrationFact[],investigations:readonly InvestigationFact[],ancestry:Ancestry,complete:boolean):FailureAttention{
    const {ordered,active,origins}=group;
    // A prior definition may remain unresolved for recovery purposes. It cannot
    // commission deliveries from before a subsequent full green.
    const diagnosis=diagnosisFor(verification);
    const failure=ordered[0]!.failure;
    // A session-specific fallback describes missing diagnostic evidence, not a
    // comparable symptom. Do not manufacture a historical blame interval for it.
    const analyses=failure.stable&&failure.module!==null?origins.map(f=>attributeOccurrence(f,diagnosis(f).priorPasses,integrations,ancestry,complete)):[];
    const unique=<T extends {number:number;revision:string;session:string}>(rows:readonly T[])=>[...new Map(rows.map(i=>[i.revision,i])).values()].sort(deliveryArrival);
    const impactCandidates=unique(analyses.flatMap(a=>a.candidates));
    const uncertain=unique(analyses.flatMap(a=>a.uncertainCandidates));
    const excludedCandidates=unique(analyses.flatMap(a=>a.excludedCandidates));
    const owners=impactCandidates.length?[]:directVerificationOwners(origins,integrations,excludedCandidates);
    const candidates=unique([...impactCandidates,...owners]);
    const uncertainCandidates=uncertain.filter(c=>!owners.some(o=>o.session===c.session));
    const attributionGaps:AttributionGap[]=[...new Set(analyses.flatMap(a=>a.gaps))].sort();
    if(owners.length)attributionGaps.push('direct-verification-owner');
    const sessions=new Set(ordered.map(f=>f.observation.session));
    const observation=active[0]?.observation;
    const ignored=ignoredDeliveries(investigations);
    const accepted=ordered.every(f=>ignoredVerification(f.observation,integrations,ignored));
    const actionable=candidates.length>0;
    return {failure,actionability:accepted?'ignored':!active.length?'historical':actionable?'investigate':'insufficient-evidence',firstObserved:sorted((origins.length?origins:firstOccurrences(ordered,ancestry)).map(o=>o.observation.revision)),observedAt:sorted(ordered.map(o=>o.observation.revision)),
        observedSessions:sorted(sessions),...(observation?{investigationObservation:{session:observation.session,revision:observation.revision}}:{}),lastKnownGood:sorted(analyses.flatMap(a=>a.passes.map(p=>p.revision))),
        candidates:candidates.map(deliveryIdentity),...(owners.length?{verificationOwners:owners.map(deliveryIdentity)}:{}),uncertainCandidates,excludedCandidates:excludedCandidates.map(deliveryIdentity),attributionGaps,
        confidence:!failure.stable||failure.module===null||attributionGaps.length>0||uncertainCandidates.length>0||!candidates.length?'ambiguous':candidates.length===1?'strong-lead':'plausible',
        otherRevisions:sorted(analyses.flatMap(a=>a.otherRevisions)),
        investigations:investigations.filter(i=>(!i.failureIds||i.failureIds.includes(failureKey(failure)))&&(sessions.has(i.targetSession)||[...candidates,...uncertainCandidates].some(c=>c.session===i.targetSession&&c.key===i.key&&c.number===i.number))).sort((a,b)=>cmp(a.session,b.session))};
}
/** Pure, deterministic interpretation. The caller acquires Git/session facts.
 * Recommendations are data; no request, receipt, check or Git action is made. */
export function planResolution(evidence:PlannerEvidence,history:RevisionHistory):ResolutionPlan{
    const ancestry=revisionAncestry(history),reachable=ancestry.ancestors(history.head);
    const verification=evidence.verification.filter(v=>reachable.has(v.revision));
    const integrations=evidence.integrations.filter(i=>reachable.has(i.revision));
    const assessed=assessVerification(verification,ancestry);
    const investigations=identifyReceiptFailures([...assessed.failuresByObservation.values()].flat(),evidence.investigations);
    const open=assessed.outstanding;
    const corrections=assessCorrections(integrations,assessed,investigations,ancestry);
    const pending=pendingCorrections(corrections);
    const unanswered=unansweredOccurrences(corrections,ancestry)(open);
    const groups=new Map<string,FailureOccurrence[]>();
    for(const f of unanswered){
        const group=groups.get(failureKey(f.failure))??[];group.push(f);groups.set(failureKey(f.failure),group);
    }
    const origins=[...groups].sort(([a],[b])=>cmp(a,b)).map(([,group])=>identifyOrigins(group,assessed,ancestry));
    const verificationAssessment=withDiagnosticBounds(assessed,origins.flatMap(g=>g.origins.filter(f=>f.failure.stable&&f.failure.module!==null)),ancestry);
    const failures=origins.map(group=>failureAttention(group,verificationAssessment,integrations,investigations,ancestry,history.complete));
    const rebaseAttention=outstandingRebases(evidence.admissions,ancestry,history.head);
    const ignored=ignoredDeliveries(investigations);
    const rebases=rebaseAttention.filter(r=>!ignored(r)),ignoredRebases=rebaseAttention.filter(ignored);
    const unverified=unverifiedDeliveries(integrations,verificationAssessment);
    const current=verificationAssessment.latest.get(history.head);
    const headVerification:ResolutionPlan['headVerification']=current?.outcome==='passed'&&!current.wholeProject?'partial':current?.outcome??'unverified';
    const wholePass=(revision:string)=>verificationAssessment.passedRevisions.has(revision);
    const openSessions=new Set(unanswered.map(f=>f.observation.session));
    for(const c of pending)openSessions.add(c.failureSession);
    const outstandingChecks=[...verification].filter(v=>v.outcome==='failed'?openSessions.has(v.session):
        v===verificationAssessment.latest.get(v.revision)&&v.outcome!=='passed'&&!wholePass(v.revision))
        .sort((a,b)=>cmp(b.completed??'',a.completed??'')||cmp(b.session,a.session));
    // A whole-project pass under a different definition is not recovery of a
    // known failure on the delivery or its shared check.
    const unresolvedDefinitions=open.filter(f=>f.failure.definition!==undefined);
    const verified=integrations.filter(i=>wholePass(i.revision)&&!unresolvedDefinitions.some(f=>
        f.observation.revision===i.revision||f.observation.batch?.members.some(m=>m.revision===i.revision&&m.session===i.session))).map(({session,key,number,task,revision})=>({session,key,number,revision,...(task?{task}:{})}))
        .sort((a,b)=>cmp(b.session,a.session)||a.number-b.number);
    const investigationAssessments=assessInvestigations(failures,investigations);
    const queue=investigationQueue(investigationAssessments);
    const queuedFailures=new Set(queue.flatMap(g=>g.members.flatMap(m=>m.failures.map(f=>failureKey(f.failure)))));
    const recommended:ResolutionPlan['recommended'][number][]=[
        ...rebases.map(r=>({action:'rebase' as const,reference:r.session})),
        ...[...queuedFailures].map(reference=>({action:'investigate' as const,reference})),
        ...(headVerification==='pending'?[{action:'wait' as const,reference:history.head}]:
            ['inconclusive','partial','unverified'].includes(headVerification)?[{action:'retry' as const,reference:history.head}]:
                headVerification==='failed'&&failures.some(f=>f.actionability==='insufficient-evidence'||f.actionability==='investigate'&&!queuedFailures.has(failureKey(f.failure)))?[{action:'inspect' as const,reference:history.head}]:[])
    ];
    return {verificationAssessment,investigationAssessments,head:history.head,headVerification,...(current?{headSession:current.session}:{}),outstandingChecks,verified,failures,corrections,pendingCorrections:pending,investigationQueue:queue,rebases,ignoredRebases,unverified,recommended,
        historicalSessions:sorted(evidence.verification.filter(v=>!reachable.has(v.revision)).map(v=>v.session))};
}
