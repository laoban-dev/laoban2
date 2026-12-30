import type {DeliveryIdentity,IntegrationFact,VerificationFact} from '../evidence/contract';
import type {revisionAncestry} from './history';
import type {FailureOccurrence} from './failures';
import {attributionRules} from './rules';

type Candidate=DeliveryIdentity&{readonly revision:string};
export type UncertainCandidate=Candidate&{readonly reason:'missing-impact'|'project-wide-validation'};
export type AttributionGap='no-comparable-pass'|'multiple-comparable-passes'|'incomplete-history'|'unrecorded-changes'|'direct-verification-owner';
export const deliveryIdentity=({key,number,revision,session,task,started,completed}:IntegrationFact):Candidate=>({key,number,revision,session,...(task?{task}:{}),...(started?{started}:{}),...(completed?{completed}:{})});

/** The integration receipt already includes the union of the two historical
 * module graphs' impacts. No current graph or comparison between deliveries
 * is relevant to this decision. Whole-workspace validation is deliberately
 * distinguished from a demonstrated impact on a particular module. */
function impactOn(i:IntegrationFact,module:string|null):'affected'|'excluded'|UncertainCandidate['reason']{
    if(module===null||i.affected.kind==='missing')return 'missing-impact';
    if(i.fullValidation)return i.changed?.includes(module)?'affected':'project-wide-validation';
    return i.affected.value.includes(module)?'affected':'excluded';
}

export function attributeOccurrence(origin:FailureOccurrence,passes:readonly VerificationFact[],integrations:readonly IntegrationFact[],
    ancestry:ReturnType<typeof revisionAncestry>,complete:boolean){
    const rules=attributionRules(
        {contains:ancestry.contains},
        (v:VerificationFact)=>v.revision,
        {revision:(d:IntegrationFact)=>d.revision,impact:(d,f:FailureOccurrence['failure'])=>impactOn(d,f.module)}
    );
    const {interval,within:inInterval,candidates,excludedCandidates,uncertainCandidates:uncertain}=rules.attribute(origin,passes)(integrations);
    const knownRevisions=new Set(interval.map(i=>i.revision));
    const unrecorded=[...ancestry.ancestors(origin.observation.revision)].filter(r=>inInterval(r)&&!knownRevisions.has(r));
    const uncertainCandidates=uncertain.map(({delivery,reason})=>({...deliveryIdentity(delivery),reason}));
    const gaps:AttributionGap[]=[];
    if(!complete)gaps.push('incomplete-history');
    if(!passes.length)gaps.push('no-comparable-pass');
    if(passes.length>1)gaps.push('multiple-comparable-passes');
    if(unrecorded.length)gaps.push('unrecorded-changes');
    return {passes,candidates,excludedCandidates,uncertainCandidates,gaps,
        otherRevisions:[...unrecorded,...excludedCandidates.map(i=>i.revision)]};
}

/** A direct check's owner is a route for investigation, not impact proof.
 * Never guess an owner for a shared or standalone check. */
export function directVerificationOwners(origins:readonly FailureOccurrence[],integrations:readonly IntegrationFact[],
    excluded:readonly IntegrationFact[]):IntegrationFact[]{
    return integrations.filter(i=>!excluded.some(e=>e.session===i.session)&&origins.some(({observation:v})=>
        !v.batch&&v.delivery?.session===i.session&&v.delivery.key===i.key&&v.delivery.number===i.number&&
        v.session===i.session&&v.revision===i.revision));
}
