import type {FailureIdentity,InvestigationFact,VerificationFact} from './contract';

const prefix='failure-scope-v1:';

/** The recorded ID already encodes the check, module, diagnostic and definition.
 * New references include the check contract and actual report that emitted it.
 * Historical IDs without a definition or report scope retain their representation. */
export const failureKey=(f:FailureIdentity):string=>f.definition===undefined&&f.reportScope===undefined?f.id:
    prefix+JSON.stringify([f.id,f.check,f.module,f.definition,f.reportScope,f.stable]);

export const observationKey=(session:string,revision:string)=>JSON.stringify([session,revision]);
export const occurrenceKey=({observation,failure}:{observation:Pick<VerificationFact,'session'|'revision'>;failure:FailureIdentity})=>
    JSON.stringify([observationKey(observation.session,observation.revision),failureKey(failure)]);

/** Interpret an old receipt only against the observation it actually addressed.
 * An ambiguous or unavailable alias proves nothing. Never edit the receipt. */
export function identifyReceiptFailures(observations:readonly {observation:VerificationFact;failure:FailureIdentity}[],
    receipts:readonly InvestigationFact[]):InvestigationFact[]{
    const bySession=new Map<string,typeof observations[number][]>();
    for(const occurrence of observations){
        const session=occurrence.observation.session;
        const rows=bySession.get(session)??[];rows.push(occurrence);bySession.set(session,rows);
    }
    return receipts.map(r=>{
        if(!r.failureIds)return r;
        const observed=(bySession.get(r.targetSession)??[]).filter(f=>!r.checkedRevision||f.observation.revision===r.checkedRevision);
        const failureIds=r.failureIds.map(id=>{
            if(id.startsWith(prefix))return id;
            const matches=[...new Set(observed.filter(f=>f.failure.id===id).map(f=>failureKey(f.failure)))];
            return matches.length===1?matches[0]!:'unresolved-receipt-v1:'+JSON.stringify(id);
        });
        return {...r,failureIds};
    });
}
