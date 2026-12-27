import type {DeliveryIdentity,IntegrationFact,VerificationFact} from '../evidence/contract';
import type {revisionAncestry} from './history';
import {priorPasses} from './failures';
import type {FailureOccurrence} from './failures';

type Candidate=DeliveryIdentity&{readonly revision:string};
export type UncertainCandidate=Candidate&{readonly reason:'missing-impact'|'project-wide-validation'};
export type AttributionGap='no-comparable-pass'|'multiple-comparable-passes'|'incomplete-history'|'unrecorded-changes';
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

export function attributeOccurrence(origin:FailureOccurrence,verification:readonly VerificationFact[],integrations:readonly IntegrationFact[],
    ancestry:ReturnType<typeof revisionAncestry>,complete:boolean){
    const passes=priorPasses(origin,verification,ancestry);
    const inInterval=(revision:string)=>ancestry.contains(revision,origin.observation.revision)&&
        (!passes.length||!passes.every(p=>ancestry.contains(revision,p.revision)));
    const interval=integrations.filter(i=>inInterval(i.revision));
    const knownRevisions=new Set(interval.map(i=>i.revision));
    const unrecorded=[...ancestry.ancestors(origin.observation.revision)].filter(r=>inInterval(r)&&!knownRevisions.has(r));
    const candidates:IntegrationFact[]=[],excludedCandidates:IntegrationFact[]=[],uncertainCandidates:UncertainCandidate[]=[];
    for(const i of interval){
        const impact=impactOn(i,origin.failure.module);
        if(impact==='affected')candidates.push(i);
        else if(impact==='excluded')excludedCandidates.push(i);
        else uncertainCandidates.push({...deliveryIdentity(i),reason:impact});
    }
    const gaps:AttributionGap[]=[];
    if(!complete)gaps.push('incomplete-history');
    if(!passes.length)gaps.push('no-comparable-pass');
    if(passes.length>1)gaps.push('multiple-comparable-passes');
    if(unrecorded.length)gaps.push('unrecorded-changes');
    return {passes,candidates,excludedCandidates,uncertainCandidates,gaps,
        otherRevisions:[...unrecorded,...excludedCandidates.map(i=>i.revision)]};
}
