import {failureKey,observationKey,occurrenceKey} from '../evidence/failure-identity';
import type {CheckFact,FailureIdentity,VerificationFact} from '../evidence/contract';
import type {revisionAncestry} from './history';
import {verificationRules} from './rules';
import type {Occurrence} from './rules';
export type FailureOccurrence=Occurrence<VerificationFact,FailureIdentity>;
const rules=(ancestry:Ancestry,failures=(v:VerificationFact)=>observedFailures(v).map(f=>f.failure),provesAbsent=covers)=>
    verificationRules<VerificationFact,FailureIdentity>({later:(before,after)=>later(after,before,ancestry),failures,provesAbsent});
type Ancestry=ReturnType<typeof revisionAncestry>;
const fallback=(v:VerificationFact,check:string,module:string|null,definition?:string,reportScope?:string):FailureIdentity=>({
    id:JSON.stringify([v.session,check,module,...(definition?[definition]:[]),'unknown failure identity']),check,module,stable:false,...(definition?{definition}:{}),...(reportScope?{reportScope}:{})
});
export function observedFailures(v:VerificationFact):FailureOccurrence[]{
    if(v.outcome!=='failed')return [];
    const failures=v.checks.kind==='known'?v.checks.value.filter(c=>c.outcome==='failed'||c.outcome==='unknown').flatMap(c=>
        c.outcome==='failed'&&c.failures.kind==='known'&&c.failures.value.length?c.failures.value:[fallback(v,c.check,c.module,c.definition,c.reportScope)]):[];
    return (failures.length?failures:[fallback(v,'unknown check',null)]).map(failure=>({failure,observation:v}));
}
const later=(a:VerificationFact,b:VerificationFact,ancestry:Ancestry)=>
    a.revision===b.revision?!!a.completed&&!!b.completed&&a.completed>b.completed:ancestry.contains(b.revision,a.revision);
/** New report contracts must match. A legacy v1 digest cannot be unpacked:
 * the recorded module report is the available historical scope evidence.
 * A successful report can establish recovery at that scope, but a different
 * failing report under an incomparable legacy definition cannot prove absence. */
function compatibility(c:CheckFact,f:FailureIdentity):'exact'|'legacy-report'|'none'{
    if(c.check!==f.check||c.module!==f.module||c.reportScope!==f.reportScope)return 'none';
    if(c.definition===f.definition)return 'exact';
    return f.module!==null&&f.reportScope!==undefined&&c.definition!==undefined&&f.definition!==undefined&&
        (c.definition.startsWith('v1:')||f.definition.startsWith('v1:'))?'legacy-report':'none';
}
/** A compatible pass is explicit scope evidence. Blocked/missing or incomplete reports cannot clear another failure. A whole-project pass can
 * cover unknown symptoms, but only when the recorded coverage says so. */
export function covers(v:VerificationFact,f:FailureIdentity):boolean{
    if(v.outcome!=='passed'&&v.outcome!=='failed')return false;
    // Legacy failures retain historical whole-project recovery behaviour.
    if(f.definition===undefined&&v.outcome==='passed'&&v.wholeProject)return true;
    if(v.checks.kind!=='known')return false;
    const compatible=v.checks.value.map(check=>({check,match:compatibility(check,f)})).filter(c=>c.match!=='none');
    // A stable, fully identified failure list also establishes absence of a
    // particular symptom. Unknown/omitted diagnostics are not such evidence.
    return compatible.length>0&&compatible.every(({check:c,match})=>c.outcome==='passed'||match==='exact'&&c.outcome==='failed'&&f.stable&&
        c.failures.kind==='known'&&c.failures.value.length>0&&c.failures.value.every(x=>x.stable&&failureKey(x)!==failureKey(f)));
}
const identity=({session,revision}:VerificationFact)=>({session,revision});
export const wholeProjectPass=(v:VerificationFact)=>v.outcome==='passed'&&v.wholeProject;
const completionOrder=(a:VerificationFact,b:VerificationFact)=>(a.completed??'').localeCompare(b.completed??'')||a.session.localeCompare(b.session);

/** One later incomplete result never replaces a definitive observation. */
export function latestVerificationByRevision(verification:readonly VerificationFact[]):Map<string,VerificationFact>{
    const rows=new Map<string,VerificationFact>();
    const definitive=(v:VerificationFact)=>v.outcome==='passed'||v.outcome==='failed';
    for(const v of [...verification].sort((a,b)=>completionOrder(b,a))){
        const previous=rows.get(v.revision);
        if(!previous||!definitive(previous)&&definitive(v)||previous.outcome==='passed'&&!previous.wholeProject&&definitive(v)&&v.wholeProject)rows.set(v.revision,v);
    }
    return rows;
}

/** Assess a snapshot once. These indexes belong to verification, not to
 * attribution, corrections or display. Only positive absence evidence is
 * retained; missing and incompatible reports never become proof. */
export function assessVerification(verification:readonly VerificationFact[],ancestry:Ancestry){
    const ordered=[...verification].sort((a,b)=>a.session.localeCompare(b.session)||a.revision.localeCompare(b.revision)||
        (a.completed??'').localeCompare(b.completed??''));
    const failuresByObservation=new Map(ordered.map(v=>[observationKey(v.session,v.revision),observedFailures(v)]));
    const failuresOf=failuresFor({failuresByObservation});
    const symptoms=new Map([...failuresByObservation.values()].flatMap(fs=>fs.map(f=>[failureKey(f.failure),f.failure] as const)));
    const absence=new Map([...symptoms].map(([key,f])=>[key,new Set(ordered.filter(v=>covers(v,f)).map(v=>observationKey(v.session,v.revision)))]));
    const provesAbsent=absenceProof({absence});
    const boundRules=rules(ancestry,v=>failuresOf(v).map(f=>f.failure),provesAbsent);
    const {outstanding,recovered}=boundRules.assess(ordered);
    const wholePasses=ordered.filter(wholeProjectPass);
    const laterWholePass=new Set(outstanding.filter(f=>wholePasses.some(v=>later(v,f.observation,ancestry))).map(occurrenceKey));
    const latest=latestVerificationByRevision(ordered);
    const passedRevisions=new Set([...latest.values()].filter(wholeProjectPass).flatMap(v=>[...ancestry.ancestors(v.revision)]));
    // Modern recovery history needs a common proof for the entire reported scope.
    // Undefined denotes legacy evidence; an empty list denotes no such proof.
    const recoveredByOccurrence=new Map(recovered.map(r=>[occurrenceKey(r.occurrence),r.proofs]));
    const recoveryByObservation=new Map<string,readonly VerificationFact[]>();
    for(const v of ordered){
        const symptoms=failuresOf(v);
        if(!symptoms.some(f=>f.failure.definition!==undefined))continue;
        const proofs=symptoms.map(f=>recoveredByOccurrence.get(occurrenceKey(f))??[]);
        recoveryByObservation.set(observationKey(v.session,v.revision),proofs[0]!.filter(p=>
            proofs.every(ps=>ps.some(q=>observationKey(q.session,q.revision)===observationKey(p.session,p.revision)))).sort(completionOrder));
    }
    return {
        observations:ordered,
        outstanding,recovered:recovered.map(({occurrence,proofs})=>({
            occurrence:{observation:identity(occurrence.observation),failure:occurrence.failure},proofs:proofs.map(identity)})),
        failuresByObservation,absence,laterWholePass,diagnoses:new Map<string,readonly VerificationFact[]>(),latest,passedRevisions,recoveryByObservation
    };
}
export type VerificationAssessment=ReturnType<typeof assessVerification>;
export const failuresFor=(assessment:{readonly failuresByObservation:ReadonlyMap<string,readonly FailureOccurrence[]>})=>(v:VerificationFact)=>
    assessment.failuresByObservation.get(observationKey(v.session,v.revision))??[];
export const absenceProof=(assessment:{readonly absence:ReadonlyMap<string,ReadonlySet<string>>})=>(v:VerificationFact,f:FailureIdentity)=>
    assessment.absence.get(failureKey(f))?.has(observationKey(v.session,v.revision))??false;
export const hasLaterWholePass=(assessment:VerificationAssessment)=>(f:FailureOccurrence)=>assessment.laterWholePass.has(occurrenceKey(f));
/** Compute maximal diagnostic bounds only for the selected origins, not every
 * inherited occurrence. Whole-project green bounds blame, not exact recovery. */
export function withDiagnosticBounds(assessment:VerificationAssessment,origins:readonly FailureOccurrence[],ancestry:Ancestry):VerificationAssessment{
    const provesAbsent=absenceProof(assessment),boundRules=rules(ancestry);
    const diagnoses=new Map(origins.map(f=>[occurrenceKey(f),boundRules.latest(assessment.observations.filter(v=>
        later(f.observation,v,ancestry)&&(wholeProjectPass(v)||provesAbsent(v,f.failure))))]));
    return {...assessment,diagnoses};
}
export const diagnosisFor=(assessment:VerificationAssessment)=>(f:FailureOccurrence)=>({
    wholeGreenAfter:hasLaterWholePass(assessment)(f),priorPasses:assessment.diagnoses.get(occurrenceKey(f))??[]
});
export const recoveryProofs=(assessment:VerificationAssessment,session:string,revision:string)=>
    assessment.recoveryByObservation.get(observationKey(session,revision));
export function outstandingFailures(verification:readonly VerificationFact[],ancestry:Ancestry):FailureOccurrence[]{
    return assessVerification(verification,ancestry).outstanding;
}
export function firstOccurrences(failures:readonly FailureOccurrence[],ancestry:Ancestry):FailureOccurrence[]{
    return rules(ancestry).first(failures);
}
