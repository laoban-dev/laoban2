import type {DeliveryIdentity,IntegrationFact,InvestigationFact,VerificationFact} from '../evidence/contract';
import type {ResolutionReference} from '../delivery/manifest';
import type {revisionAncestry} from './history';
import {covers,observedFailures} from './failures';
import type {FailureOccurrence} from './failures';

export interface CorrectionAssessment {
    readonly target:ResolutionReference;
    readonly response:DeliveryIdentity&{readonly revision:string};
    readonly failureSession:string;
    readonly failureIds:readonly string[];
    readonly proof?:{readonly session:string;readonly revision:string};
}

const matches=(a:DeliveryIdentity,b:ResolutionReference)=>a.session===b.session&&a.key===b.key&&a.number===b.number;

/** An integrated answer and a verified answer are different facts. Only
 * exact references to a reachable failed observation can retire its request.
 * A failure at or after the corrective revision is new evidence. */
export function assessCorrections(integrations:readonly IntegrationFact[],verification:readonly VerificationFact[],
    investigations:readonly InvestigationFact[],ancestry:ReturnType<typeof revisionAncestry>):CorrectionAssessment[]{
    const result:CorrectionAssessment[]=[];
    for(const response of integrations)for(const target of response.resolves??[]){
        const original=verification.find(v=>(v.outcome==='failed'||v.outcome==='inconclusive')&&v.session===target.session&&
            (v.delivery&&matches(v.delivery,target)||integrations.some(i=>matches(i,target)&&i.revision===v.revision)||
                investigations.some(i=>i.targetSession===target.session&&i.key===target.key&&i.number===target.number&&i.kind==='requested')));
        if(!original||original.revision===response.revision||!ancestry.contains(original.revision,response.revision))continue;
        const requests=investigations.filter(i=>i.kind==='requested'&&matches({...i,session:i.targetSession},target)&&
            (i.completed&&response.started?i.completed<=response.started:i.session<response.session)&&
            (!i.sourceRevision||ancestry.contains(i.sourceRevision,response.revision)));
        // The existing manifest reference identifies the failed observation,
        // not a particular request. Conflicting requested scopes are ambiguous;
        // do not guess which request the corrective archive was answering.
        const scopes=new Set(requests.map(i=>i.failureIds===undefined?null:JSON.stringify([...new Set(i.failureIds)].sort())));
        if(scopes.size>1)continue;
        const request=requests[0];
        // A shared observation needs a scoped request. Legacy single-delivery
        // references with one symptom retain their semantics, never a whole batch
        // or several unrelated symptoms without recorded scope.
        const all=observedFailures(original);
        const symptoms=request?.failureIds!==undefined?all.filter(f=>request.failureIds!.includes(f.failure.id)):
            original.batch||all.length>1?[]:all;
        if(all.length&&!symptoms.length)continue;
        const proof=verification.filter(v=>v.completed!==null&&ancestry.contains(response.revision,v.revision)&&
            (symptoms.length?symptoms.every(f=>covers(v,f.failure)):v.outcome==='passed'&&v.wholeProject)&&
            !integrations.some(other=>other.revision!==response.revision&&ancestry.contains(response.revision,other.revision)&&
                ancestry.contains(other.revision,v.revision)&&other.resolves?.some(r=>matches(r,target)))).sort((a,b)=>(a.completed??'').localeCompare(b.completed??'')||a.session.localeCompare(b.session))[0];
        const {session,key,number,task,revision}=response;
        result.push({target,response:{session,key,number,revision,...(task?{task}:{})},failureSession:original.session,failureIds:symptoms.map(f=>f.failure.id),
            ...(proof?{proof:{session:proof.session,revision:proof.revision}}:{})});
    }
    return result.sort((a,b)=>a.target.session.localeCompare(b.target.session)||a.response.session.localeCompare(b.response.session));
}

/** A proof for a different candidate or scope cannot retire this response. */
export function pendingCorrections(corrections:readonly CorrectionAssessment[]):CorrectionAssessment[]{
    return corrections.filter(c=>!c.proof&&!corrections.some(other=>other.proof&&matches(other.target,c.target)&&other.response.session>c.response.session&&
        c.failureIds.every(id=>other.failureIds.includes(id))));
}

/** A response retires investigation of its original open symptom and its
 * inherited pre-response observations, not the failure evidence itself.
 * A recurrence after a compatible pass or at/after the response is new. */
export const unansweredOccurrences=(corrections:readonly CorrectionAssessment[],ancestry:ReturnType<typeof revisionAncestry>)=>
    (open:readonly FailureOccurrence[]):FailureOccurrence[]=>{
        const key=(f:FailureOccurrence)=>JSON.stringify([f.observation.session,f.failure.id]);
        const answered=new Set(corrections.flatMap(c=>c.failureIds.flatMap(id=>{
            const original=open.find(f=>f.observation.session===c.failureSession&&f.failure.id===id);
            return original?open.filter(f=>f.failure.id===id&&f.observation.revision!==c.response.revision&&
                ancestry.contains(original.observation.revision,f.observation.revision)&&
                ancestry.contains(f.observation.revision,c.response.revision)).map(key):[];
        })));
        return open.filter(f=>!answered.has(key(f)));
    };
