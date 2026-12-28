/** Representation-independent operations over already acquired evidence. */
export interface RevisionOps<R> {
    readonly contains:(ancestor:R,descendant:R)=>boolean;
}
export interface VerificationOps<V,F> {
    /** Strict observation order: descendant revision or later completion at the same revision. */
    readonly later:(before:V,after:V)=>boolean;
    readonly failures:(v:V)=>readonly F[];
    readonly provesAbsent:(v:V,f:F)=>boolean;
}
export type Impact = 'affected'|'excluded'|'missing-impact'|'project-wide-validation';
export interface DeliveryOps<D,F,R> {
    readonly revision:(d:D)=>R;
    readonly impact:(d:D,f:F)=>Impact;
}
export interface Occurrence<V,F> {
    readonly observation:V;
    readonly failure:F;
}

/** Bind capabilities once; each rule only reads its arguments. A later
 * observation can recover a failure only with positive evidence of absence. */
export function verificationRules<V,F>(checks:VerificationOps<V,F>){
    const later=(before:V)=>(after:V)=>checks.later(before,after);
    const latest=(observations:readonly V[])=>observations.filter(v=>!observations.some(other=>other!==v&&later(v)(other)));
    const occurrences=(observations:readonly V[])=>observations.flatMap(observation=>
        checks.failures(observation).map(failure=>({observation,failure})));
    // Retain the proof observations rather than throwing them away after
    // filtering. Multiple compatible proofs can support a historical view.
    const assess=(observations:readonly V[])=>{
        const outstanding:Occurrence<V,F>[]=[],recovered:{occurrence:Occurrence<V,F>;proofs:readonly V[]}[]=[];
        for(const occurrence of occurrences(observations)){
            const proofs=observations.filter(v=>later(occurrence.observation)(v)&&checks.provesAbsent(v,occurrence.failure));
            if(proofs.length)recovered.push({occurrence,proofs});
            else outstanding.push(occurrence);
        }
        return {outstanding,recovered};
    };
    const outstanding=(observations:readonly V[])=>assess(observations).outstanding;
    // The caller supplies occurrences of one failure identity, not all failures.
    const first=(group:readonly Occurrence<V,F>[])=>group.filter(f=>
        !group.some(other=>other!==f&&later(other.observation)(f.observation)));
    return {later,latest,assess,outstanding,first};
}

/** A delivery must be on the failure's ancestry and not already contained
 * in every maximal known-good revision. No bound means uncertain history,
 * not a fabricated earlier pass. */
export function attributionRules<R,V,F,D>(revisions:RevisionOps<R>,revisionOf:(v:V)=>R,deliveries:DeliveryOps<D,F,R>){
    const inWindow=(origin:Occurrence<V,F>,passes:readonly V[])=>(revision:R)=>
        revisions.contains(revision,revisionOf(origin.observation))&&
        (!passes.length||!passes.every(p=>revisions.contains(revision,revisionOf(p))));
    const partition=(origin:Occurrence<V,F>)=>(interval:readonly D[])=>{
        const candidates:D[]=[],excludedCandidates:D[]=[],uncertainCandidates:{delivery:D;reason:Exclude<Impact,'affected'|'excluded'>}[]=[];
        for(const delivery of interval){
            const impact=deliveries.impact(delivery,origin.failure);
            if(impact==='affected')candidates.push(delivery);
            else if(impact==='excluded')excludedCandidates.push(delivery);
            else uncertainCandidates.push({delivery,reason:impact});
        }
        return {candidates,excludedCandidates,uncertainCandidates};
    };
    const attribute=(origin:Occurrence<V,F>,passes:readonly V[])=>(integrations:readonly D[])=>{
        const within=inWindow(origin,passes);
        const interval=integrations.filter(d=>within(deliveries.revision(d)));
        return {interval,within,...partition(origin)(interval)};
    };
    return {attribute};
}
