import type {VerificationFact} from '../evidence/contract';
import type {ResolutionPlan} from './resolution-planner';
import type {Verification,VerificationState} from '../attention';

export interface VerificationView {current:VerificationState;rows:Verification[];session?:string|undefined}
const owner=(e:Verification)=>e.batch?.session??e.session;
const state=(v:VerificationFact):VerificationState=>v.outcome;
/** Supply the existing status presentation with the planner's verification
 * decisions.
 * Do not reinterpret a batch member as a second independent check. */
export function projectVerification(plan:ResolutionPlan,evidence:readonly Verification[]):VerificationView{
    const remaining=new Map(plan.outstandingChecks.map(v=>[v.session,v]));
    const rows:Verification[]=[],seen=new Set<string>();
    for(const e of evidence){
        const session=owner(e),v=session&&remaining.get(session);
        if(!v)continue;
        const key=e.revision+'/'+session;
        if(seen.has(key))continue;seen.add(key);
        rows.push({...e,state:state(v)});
    }
    // A successful scoped check is definitive for its scope, but the whole
    // revision remains unverified. Inconclusive means evidence could not
    // establish the outcome, not that only a subset was checked.
    const current=plan.headSession?plan.headVerification==='partial'?'unverified':plan.headVerification:'unverified';
    return {rows,current,session:plan.headSession};
}
