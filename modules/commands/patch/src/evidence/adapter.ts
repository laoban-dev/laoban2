import type {StatusRecord} from '@laoban/session';
import type {DeliveryHistoryRecord} from '../index';
import {taskPatches} from '../task-activity';
import {parseManifest} from '../delivery/manifest';
import {normaliseDeliveryFacts} from './delivery-facts';
import {normaliseVerificationFacts} from './verification-facts';
import {normaliseInvestigationFacts} from './investigation-facts';
import type {PlannerEvidence,CheckFact} from './contract';

/** Existing session records are the authority; do not invent graphs for old
 * deliveries. Details of a shared check belong only to its actual owner. */
export function normalisePlannerEvidence(records:readonly DeliveryHistoryRecord[],observations:readonly StatusRecord[],project:string,
    wholeProjectSessions:ReadonlyMap<string,string>=new Map(),blockedBySession:ReadonlyMap<string,readonly CheckFact[]>=new Map()):PlannerEvidence{
    const bySession=new Map(records.map(r=>[r.session,r])),patches=taskPatches(records,parseManifest,project);
    const taskByKey=new Map(patches.flatMap(p=>p.manifest?[[p.key,p.manifest.thread] as const]:[]));
    const patchBySession=new Map(patches.map(p=>[p.session,p]));
    const {integrations,admissions}=normaliseDeliveryFacts(patches,bySession,taskByKey);
    const verification=normaliseVerificationFacts({records,observations,project,bySession,patchBySession,taskByKey,wholeProjectSessions,blockedBySession},integrations);
    return {integrations,admissions,verification,investigations:normaliseInvestigationFacts(records)};
}

export {wholeProjectRevision} from './verification-facts';
