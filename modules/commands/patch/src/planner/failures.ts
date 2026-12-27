import type {FailureIdentity,VerificationFact} from '../evidence/contract';
import type {revisionAncestry} from './history';
export interface FailureOccurrence {
    readonly failure:FailureIdentity;
    readonly observation:VerificationFact;
}
type Ancestry=ReturnType<typeof revisionAncestry>;
const fallback=(v:VerificationFact,check:string,module:string|null,definition?:string):FailureIdentity=>({
    id:JSON.stringify([v.session,check,module,...(definition?[definition]:[]),'unknown failure identity']),check,module,stable:false,...(definition?{definition}:{})
});
export function observedFailures(v:VerificationFact):FailureOccurrence[]{
    if(v.outcome!=='failed')return [];
    const failures=v.checks.kind==='known'?v.checks.value.filter(c=>c.outcome==='failed'||c.outcome==='unknown').flatMap(c=>
        c.outcome==='failed'&&c.failures.kind==='known'&&c.failures.value.length?c.failures.value:[fallback(v,c.check,c.module,c.definition)]):[];
    return (failures.length?failures:[fallback(v,'unknown check',null)]).map(failure=>({failure,observation:v}));
}
const later=(a:VerificationFact,b:VerificationFact,ancestry:Ancestry)=>
    a.revision===b.revision?!!a.completed&&!!b.completed&&a.completed>b.completed:ancestry.contains(b.revision,a.revision);
/** A compatible pass is explicit scope evidence. Blocked/missing or incomplete reports cannot clear another failure. A whole-project pass can
 * cover unknown symptoms, but only when the recorded coverage says so. */
export function covers(v:VerificationFact,f:FailureIdentity):boolean{
    if(v.outcome!=='passed'&&v.outcome!=='failed')return false;
    // Legacy failures retain historical whole-project recovery behaviour.
    if(f.definition===undefined&&v.outcome==='passed'&&v.wholeProject)return true;
    if(v.checks.kind!=='known')return false;
    const compatible=v.checks.value.filter(c=>c.check===f.check&&c.module===f.module&&c.definition===f.definition);
    // A stable, fully identified failure list also establishes absence of a
    // particular symptom. Unknown/omitted diagnostics are not such evidence.
    return compatible.length>0&&compatible.every(c=>c.outcome==='passed'||c.outcome==='failed'&&f.stable&&
        c.failures.kind==='known'&&c.failures.value.length>0&&c.failures.value.every(x=>x.stable&&x.id!==f.id));
}
export function outstandingFailures(verification:readonly VerificationFact[],ancestry:Ancestry):FailureOccurrence[]{
    const all=verification.flatMap(observedFailures);
    return all.filter(f=>!verification.some(v=>later(v,f.observation,ancestry)&&covers(v,f.failure)));
}
/** A clean whole-project green bounds diagnosis even when the check definition
 * changed. It does not establish recovery of an earlier, differently defined symptom. */
export function wholeGreenAfter(f:FailureOccurrence,verification:readonly VerificationFact[],ancestry:Ancestry):boolean{
    return verification.some(v=>v.wholeProject&&v.outcome==='passed'&&later(v,f.observation,ancestry));
}
export function priorPasses(f:FailureOccurrence,verification:readonly VerificationFact[],ancestry:Ancestry):VerificationFact[]{
    const prior=verification.filter(v=>later(f.observation,v,ancestry)&&(v.wholeProject&&v.outcome==='passed'||covers(v,f.failure)));
    return prior.filter(v=>!prior.some(other=>v!==other&&later(other,v,ancestry)));
}
export function firstOccurrences(failures:readonly FailureOccurrence[],ancestry:Ancestry):FailureOccurrence[]{
    return failures.filter(f=>!failures.some(other=>other!==f&&later(f.observation,other.observation,ancestry)));
}
