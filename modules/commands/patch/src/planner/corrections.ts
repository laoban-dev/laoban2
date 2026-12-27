import type {DeliveryIdentity,IntegrationFact,InvestigationFact,VerificationFact} from '../evidence/contract';
import type {ResolutionReference} from '../delivery/manifest';
import type {revisionAncestry} from './history';
import {covers,observedFailures} from './failures';

export interface CorrectionAssessment {
    readonly target:ResolutionReference;
    readonly response:DeliveryIdentity&{readonly revision:string};
    readonly failureSession:string;
    readonly proof?:{readonly session:string;readonly revision:string};
}

const matches=(a:DeliveryIdentity,b:ResolutionReference)=>a.session===b.session&&a.key===b.key&&a.number===b.number;

/** An integrated answer and a verified answer are different facts. Only
 * exact references to a reachable failed observation can retire its request.
 * A later observation (even of the same symptom) is a new investigation. */
export function assessCorrections(integrations:readonly IntegrationFact[],verification:readonly VerificationFact[],
    investigations:readonly InvestigationFact[],ancestry:ReturnType<typeof revisionAncestry>):CorrectionAssessment[]{
    const result:CorrectionAssessment[]=[];
    for(const response of integrations)for(const target of response.resolves??[]){
        const original=verification.find(v=>(v.outcome==='failed'||v.outcome==='inconclusive')&&v.session===target.session&&
            (v.delivery&&matches(v.delivery,target)||integrations.some(i=>matches(i,target)&&i.revision===v.revision)||
                investigations.some(i=>i.targetSession===target.session&&i.key===target.key&&i.number===target.number&&i.kind==='requested')));
        if(!original||original.revision===response.revision||!ancestry.contains(original.revision,response.revision))continue;
        const symptoms=observedFailures(original);
        const proof=verification.filter(v=>v.completed!==null&&ancestry.contains(response.revision,v.revision)&&
            (symptoms.length?symptoms.every(f=>covers(v,f.failure)):v.outcome==='passed'&&v.wholeProject)&&
            !integrations.some(other=>other.revision!==response.revision&&ancestry.contains(response.revision,other.revision)&&
                ancestry.contains(other.revision,v.revision)&&other.resolves?.some(r=>matches(r,target)))).sort((a,b)=>(a.completed??'').localeCompare(b.completed??'')||a.session.localeCompare(b.session))[0];
        const {session,key,number,task,revision}=response;
        result.push({target,response:{session,key,number,revision,...(task?{task}:{})},failureSession:original.session,
            ...(proof?{proof:{session:proof.session,revision:proof.revision}}:{})});
    }
    return result.sort((a,b)=>a.target.session.localeCompare(b.target.session)||a.response.session.localeCompare(b.response.session));
}
