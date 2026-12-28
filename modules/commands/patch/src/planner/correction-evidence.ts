import {failureKey} from '../evidence/failure-identity';
import type {IntegrationFact,InvestigationFact,VerificationFact,FailureIdentity} from '../evidence/contract';
import type {ResolutionReference} from '../delivery/manifest';
import {resolutionIdentity} from '../delivery/manifest';
import type {RevisionOps} from './rules';
import type {VerificationAssessment} from './failures';
import {failuresFor} from './failures';

export interface CorrectionDeclaration {
    readonly target:ResolutionReference;
    readonly response:IntegrationFact;
}
export interface AssociatedCorrection extends CorrectionDeclaration {
    readonly original:VerificationFact;
    readonly failures:readonly FailureIdentity[];
}
export const matches=(a:ResolutionReference,b:ResolutionReference)=>resolutionIdentity(a)===resolutionIdentity(b);
export const correctionDeclarations=(integrations:readonly IntegrationFact[]):CorrectionDeclaration[]=>
    integrations.flatMap(response=>(response.resolves??[]).map(target=>({response,target})));

/** Bind declarations to exact historical observations. Legacy unscoped or
 * ambiguous references are not guessed. No proof is calculated here. */
export function associateCorrections(declarations:readonly CorrectionDeclaration[],integrations:readonly IntegrationFact[],
    verification:VerificationAssessment,investigations:readonly InvestigationFact[],ancestry:RevisionOps<string>):AssociatedCorrection[]{
    const result:AssociatedCorrection[]=[];
    for(const declaration of declarations){
        const {response,target}=declaration;
        const original=verification.observations.find(v=>(v.outcome==='failed'||v.outcome==='inconclusive')&&v.session===target.session&&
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
        if(scopes.size>1||requests.some(r=>r.checkedRevision!==undefined&&r.checkedRevision!==original.revision))continue;
        const request=requests[0];
        // A shared observation needs a scoped request. Legacy single-delivery
        // references with one symptom retain their semantics, never a whole batch
        // or several unrelated symptoms without recorded scope.
        const all=failuresFor(verification)(original);
        const symptoms=request?.failureIds!==undefined?all.filter(f=>request.failureIds!.includes(failureKey(f.failure))):
            original.batch||all.length>1?[]:all;
        if(all.length&&!symptoms.length||request?.failureIds?.some(id=>!symptoms.some(f=>failureKey(f.failure)===id)))continue;
        result.push({...declaration,original,failures:symptoms.map(f=>f.failure)});
    }
    return result;
}
