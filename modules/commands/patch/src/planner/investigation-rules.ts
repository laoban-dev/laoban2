/** The scope and receipt adapters own representation and legacy compatibility. */
export interface InvestigationOps<I,R> {
    readonly addresses:(receipt:R,investigation:I)=>boolean;
    readonly requested:(receipt:R,investigation:I)=>boolean;
    readonly ignored:(receipt:R)=>boolean;
    readonly noChange:(receipt:R,request:R,latest:R,investigation:I)=>boolean;
    readonly unconfirmed:(receipt:R)=>boolean;
}

export interface InvestigationAssessment<R> {
    readonly state:'ignored'|'no-change'|'requested'|'unrequested';
    readonly ignored:R|undefined;
    readonly request:R|undefined;
    readonly noChange:R|undefined;
    readonly unconfirmed:R|undefined;
}

/** Receipts are supplied newest first. An unchanged replay does not undo a
 * completed investigation; a new source or expanded scope can. None of these
 * states is verification evidence. */
export function investigationRules<I,R>(ops:InvestigationOps<I,R>){
    const identify=(receipts:readonly R[])=>(i:I):InvestigationAssessment<R>=>{
        const matching=receipts.filter(r=>ops.addresses(r,i));
        const requests=matching.filter(r=>ops.requested(r,i));
        const request=requests[0];
        const noChange=request===undefined?undefined:matching.find(r=>requests.some(q=>ops.noChange(r,q,request,i)));
        const ignored=matching.find(ops.ignored);
        const state=ignored!==undefined?'ignored':noChange!==undefined?'no-change':request!==undefined?'requested':'unrequested';
        return {state,ignored,request,noChange,unconfirmed:matching.find(ops.unconfirmed)} as const;
    };
    return {identify};
}
