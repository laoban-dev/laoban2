import type {AdmissionFact,DeliveryIdentity,IntegrationFact,InvestigationFact,VerificationFact} from '../evidence/contract';
import type {VerificationAssessment} from './failures';
export {latestVerificationByRevision} from './failures';

import type {revisionAncestry} from './history';
type Ancestry=ReturnType<typeof revisionAncestry>;
const identity=(r:DeliveryIdentity)=>JSON.stringify([r.session,r.key,r.number]);
export function ignoredDeliveries(investigations:readonly InvestigationFact[]){
    const ignored=new Set(investigations.filter(r=>r.kind==='ignored').map(r=>identity({...r,session:r.targetSession})));
    return (delivery:DeliveryIdentity)=>ignored.has(identity(delivery));
}

/** Select the latest unresolved attempt before applying human attention decisions.
 * Ignoring the newest attempt must not resurrect an earlier failed attempt. */
export function outstandingRebases(admissions:readonly AdmissionFact[],ancestry:Ancestry,head:string):AdmissionFact[]{
    const accepted=admissions.filter(a=>a.outcome==='integrated'&&a.revision!==null&&ancestry.contains(a.revision,head));
    const superseded=new Set(accepted.flatMap(a=>a.supersedes));
    const dismissed=admissions.filter(a=>a.outcome==='ignored-present');
    const latest=new Map<string,AdmissionFact>();
    const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
    for(const a of [...admissions].sort((a,b)=>b.attempt-a.attempt||cmp(b.session,a.session))){
        if(a.outcome!=='rebase'||latest.has(a.key)||superseded.has(a.key)||[...accepted,...dismissed].some(i=>i.key===a.key&&i.attempt>=a.attempt))continue;
        latest.set(a.key,a);
    }
    return [...latest.values()].sort((a,b)=>a.number-b.number||cmp(a.key,b.key));
}

export interface UnverifiedDelivery extends DeliveryIdentity {
    readonly revision:string;
    readonly state:'pending'|'unverified';
}

/** Report integrations lacking a completed check, not old failed checks as
 * pending. A whole-project descendant pass covers earlier integrated trees.
 * A batch completion is evidence of a check, never proof of individual blame. */
export function unverifiedDeliveries(integrations:readonly IntegrationFact[],verification:VerificationAssessment):UnverifiedDelivery[]{
    const observations=verification.observations;
    return integrations.flatMap((i):UnverifiedDelivery[]=>{
        if(verification.passedRevisions.has(i.revision))return [];
        const related=observations.filter(v=>v.revision===i.revision||v.batch?.members.some(m=>m.session===i.session&&m.revision===i.revision));
        if(related.some(v=>v.outcome==='passed'||v.outcome==='failed'||v.outcome==='inconclusive'))return [];
        return [{session:i.session,key:i.key,number:i.number,revision:i.revision,...(i.task?{task:i.task}:{}),
            state:related.some(v=>v.outcome==='pending')?'pending':'unverified'}];
    }).sort((a,b)=>a.session<b.session?1:a.session>b.session?-1:a.number-b.number);
}

/** An ignore is acceptance of a particular delivery/check, not of every
 * symptom or candidate. A shared check requires acceptance of every member. */
export function ignoredVerification(v:VerificationFact,integrations:readonly IntegrationFact[],ignored:(delivery:DeliveryIdentity)=>boolean):boolean{
    if(!v.batch&&v.delivery?.session===v.session)return ignored(v.delivery);
    const members=v.batch?.members??[{session:v.session,revision:v.revision}];
    return members.every(m=>integrations.some(i=>i.session===m.session&&i.revision===m.revision&&ignored(i)));
}
