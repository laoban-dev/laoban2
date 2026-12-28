import type {RevisionOps,VerificationOps} from './rules';

export interface CorrectionOps<C,R,F> {
    readonly revision:(c:C)=>R;
    readonly sameTarget:(a:C,b:C)=>boolean;
    readonly failures:(c:C)=>readonly F[];
}
export interface ProofOps<V,R,F> extends Pick<VerificationOps<V,F>,'provesAbsent'> {
    readonly revision:(v:V)=>R;
    readonly completed:(v:V)=>boolean;
    readonly wholeProjectPass:(v:V)=>boolean;
    readonly compareCompletion:(a:V,b:V)=>number;
}

/** A correction is an answer, not proof. Even a later unbound declaration
 * can invalidate the proof window of an earlier answer to the same target. */
export function correctionRules<C,R,F,V>(revisions:RevisionOps<R>,corrections:CorrectionOps<C,R,F>,checks:ProofOps<V,R,F>){
    const includes=(c:C)=>(v:V)=>revisions.contains(corrections.revision(c),checks.revision(v));
    const provesRecovery=(c:C)=>(v:V)=>{
        const failures=corrections.failures(c);
        return failures.length?failures.every(f=>checks.provesAbsent(v,f)):checks.wholeProjectPass(v);
    };
    const overtaken=(all:readonly C[])=>(c:C)=>(v:V)=>all.some(other=>
        corrections.sameTarget(c,other)&&
        revisions.contains(corrections.revision(c),corrections.revision(other))&&
        !revisions.contains(corrections.revision(other),corrections.revision(c))&&includes(other)(v));
    const proof=(all:readonly C[],verification:readonly V[])=>(c:C)=>verification
        .filter(checks.completed)
        .filter(includes(c))
        .filter(provesRecovery(c))
        .filter(v=>!overtaken(all)(c)(v))
        .sort(checks.compareCompletion)[0];
    return {proof};
}
