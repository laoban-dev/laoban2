import type {DeliveryHistoryRecord} from '../index';
import {recordedDelivery} from '../task-activity';
import type {TaskPatch} from '../task-activity';
import {sha} from '../delivery/validation';
import {readIntegrationImpact} from './impact-record';
import type {AdmissionFact,DeliveryIdentity,IntegrationFact,PlannerEvidence,TaskIdentity} from './contract';

type DeliveryFacts=readonly [integration:IntegrationFact|undefined,admission:AdmissionFact|undefined];

function integrationFact(patch:TaskPatch,d:Readonly<Record<string,unknown>>,identity:DeliveryIdentity,revision:string|null):IntegrationFact|undefined{
    if(revision===null||d.patchCheck!==true)return undefined;
    const parent=sha(d.parentRevision)?d.parentRevision:null;
    return {...identity,attempt:patch.manifest?.change.attempt??null,revision,parent,
        ...(patch.started?{started:patch.started}:{}),...(patch.completed?{completed:patch.completed}:{}),
        ...(patch.manifest?.resolves?.length?{resolves:patch.manifest.resolves}:{}),...readIntegrationImpact(d.impact,parent,revision)};
}

function admissionFact(patch:TaskPatch,d:Readonly<Record<string,unknown>>,identity:DeliveryIdentity,revision:string|null):AdmissionFact|undefined{
    if(!patch.manifest)return undefined;
    const outcome=patch.state==='ignored — present'?'ignored-present':d.patchCheck===false?'rebase':
        revision!==null&&d.patchCheck===true?'integrated':undefined;
    return outcome===undefined?undefined:{...identity,attempt:patch.manifest.change.attempt,outcome,revision,supersedes:patch.manifest.supersedes??[]};
}

function deliveryFacts(patch:TaskPatch,d:Readonly<Record<string,unknown>>,taskByKey:ReadonlyMap<string,TaskIdentity>):DeliveryFacts{
    const revision=sha(patch.revision)?patch.revision:null;
    const task=patch.manifest?.thread??taskByKey.get(patch.key);
    const identity:DeliveryIdentity={...(task?{task}:{}),session:patch.session,key:patch.key,number:patch.number};
    return [integrationFact(patch,d,identity,revision),admissionFact(patch,d,identity,revision)];
}

/** Project already ordered task history into independent facts. Integration
 * needs explicit commit evidence; admission also describes rejected or ignored
 * deliveries. A legacy manifestless integration is not an admission. */
export function normaliseDeliveryFacts(patches:readonly TaskPatch[],bySession:ReadonlyMap<string,DeliveryHistoryRecord>,
                                       taskByKey:ReadonlyMap<string,TaskIdentity>):Pick<PlannerEvidence,'integrations'|'admissions'>{
    const integrations:IntegrationFact[]=[],admissions:AdmissionFact[]=[];
    for(const patch of patches){
        const raw=bySession.get(patch.session),d=raw&&recordedDelivery(raw);
        if(!d)continue;
        const [integration,admission]=deliveryFacts(patch,d,taskByKey);
        if(integration)integrations.push(integration);
        if(admission)admissions.push(admission);
    }
    return {integrations,admissions};
}
