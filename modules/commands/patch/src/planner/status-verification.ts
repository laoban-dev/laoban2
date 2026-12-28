import type {PlannerEvidence,VerificationFact} from '../evidence/contract';
import type {ResolutionPlan} from './resolution-planner';
import type {Verification,VerificationState} from '../attention';

export interface VerificationView {current:VerificationState;rows:Verification[];session?:string|undefined}
const owner=(e:Verification)=>e.batch?.session??e.session;
const state=(v:VerificationFact):VerificationState=>v.outcome;
/** Supply the existing status presentation with the planner's verification
 * decisions. Legacy thread-only evidence still survives session pruning.
 * Do not reinterpret a batch member as a second independent check. */
export function projectVerification(plan:ResolutionPlan,facts:PlannerEvidence,evidence:readonly Verification[],legacy:VerificationView):VerificationView{
    const known=new Set(facts.verification.map(v=>v.session));
    const remaining=new Map(plan.outstandingChecks.map(v=>[v.session,v]));
    const rows:Verification[]=[],seen=new Set<string>();
    for(const e of evidence){
        const session=owner(e),v=session&&remaining.get(session);
        if(!v)continue;
        const key=e.revision+'/'+session;
        if(seen.has(key))continue;seen.add(key);
        rows.push({...e,state:state(v)});
    }
    for(const e of legacy.rows)if(!owner(e)||!known.has(owner(e)!))rows.push(e);
    // A successful scoped check is definitive for its scope, but the whole
    // revision remains unverified. Inconclusive means evidence could not
    // establish the outcome, not that only a subset was checked.
    const current=plan.headSession?plan.headVerification==='partial'?'unverified':plan.headVerification:legacy.current;
    return {rows,current,session:plan.headSession??legacy.session};
}
