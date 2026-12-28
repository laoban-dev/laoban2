import type {CheckFact,FailureIdentity,VerificationFact} from '../evidence/contract';
import type {revisionAncestry} from './history';
import {verificationRules} from './rules';
import type {Occurrence} from './rules';
export type FailureOccurrence=Occurrence<VerificationFact,FailureIdentity>;
const rules=(ancestry:Ancestry)=>verificationRules<VerificationFact,FailureIdentity>({
    later:(before,after)=>later(after,before,ancestry),
    failures:v=>observedFailures(v).map(f=>f.failure),
    provesAbsent:covers
});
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
    const compatible=v.checks.value.filter(c=>compatibility(c,f)!=='none');
    // A stable, fully identified failure list also establishes absence of a
    // particular symptom. Unknown/omitted diagnostics are not such evidence.
    return compatible.length>0&&compatible.every(c=>c.outcome==='passed'||compatibility(c,f)==='exact'&&c.outcome==='failed'&&f.stable&&
        c.failures.kind==='known'&&c.failures.value.length>0&&c.failures.value.every(x=>x.stable&&x.id!==f.id));
}
export function assessVerification(verification:readonly VerificationFact[],ancestry:Ancestry){
    // Canonical order for the retained observation/proof result, independent
    // of the order in which worker or session records were acquired.
    const ordered=[...verification].sort((a,b)=>a.session.localeCompare(b.session)||a.revision.localeCompare(b.revision)||
        (a.completed??'').localeCompare(b.completed??''));
    const {outstanding,recovered}=rules(ancestry).assess(ordered);
    // Reference the retained source facts by their exact identities. Do not
    // copy full report payloads for every historical proof in diagnostic JSON.
    const identity=({session,revision}:VerificationFact)=>({session,revision});
    return {outstanding,recovered:recovered.map(({occurrence,proofs})=>({
        occurrence:{observation:identity(occurrence.observation),failure:occurrence.failure},proofs:proofs.map(identity)}))};
}
export type VerificationAssessment=ReturnType<typeof assessVerification>;
export function outstandingFailures(verification:readonly VerificationFact[],ancestry:Ancestry):FailureOccurrence[]{
    return assessVerification(verification,ancestry).outstanding;
}
/** A clean whole-project green bounds diagnosis even when the check definition
 * changed. It does not establish recovery of an earlier, differently defined symptom. */
export function wholeGreenAfter(f:FailureOccurrence,verification:readonly VerificationFact[],ancestry:Ancestry):boolean{
    return verification.some(v=>v.wholeProject&&v.outcome==='passed'&&later(v,f.observation,ancestry));
}
export function priorPasses(f:FailureOccurrence,verification:readonly VerificationFact[],ancestry:Ancestry):VerificationFact[]{
    const prior=verification.filter(v=>later(f.observation,v,ancestry)&&(v.wholeProject&&v.outcome==='passed'||covers(v,f.failure)));
    return rules(ancestry).latest(prior);
}
export function firstOccurrences(failures:readonly FailureOccurrence[],ancestry:Ancestry):FailureOccurrence[]{
    return rules(ancestry).first(failures);
}
