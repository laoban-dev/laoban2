import type {PatchServices,DeliveryResult,DeliverySession} from './index';
import type {Scope} from './project-scope';
import {allocatePatchId,parsePatchIds,legacyNumbers} from './patch-ids';
import {taskPatches} from './task-activity';
import {parseManifest} from './delivery/manifest';

export async function reservePatchId(s:PatchServices,q:Scope,key:string,result:DeliveryResult,session?:DeliverySession){
    const saved=parsePatchIds(await s.patchAccess.readPatchIds(q.root,q.gitDirectory));
    const records=await s.readDeliverySessions(q.root,q.project,q.gitDirectory);
    const history=taskPatches(records.filter(r=>r.session!==session?.id),parseManifest,q.project);
    const allocated=allocatePatchId(saved,history,records.length,key);
    // Do not discard the old mapping until all retained assignments are
    // durably recorded. Retrying a partially migrated registry is harmless.
    if(!saved||legacyNumbers(saved))await s.persistLegacyPatchNumbers(q.root,history);
    if(!saved||legacyNumbers(saved)||saved.next!==allocated.counter.next)await s.patchAccess.writePatchIds(q.root,allocated.counter,q.gitDirectory);
    result.patchNumber=allocated.number;
}
