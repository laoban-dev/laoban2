import {missingImpact,revisionSnapshot} from '@laoban/module-discovery';
import type {ImpactService,ImpactObservation} from '@laoban/module-discovery';
import type {DeliveryResult,DeliverySession} from '../index';

/** The receipt established the exact parent and committed tree under lock.
 * Acquire only immutable revisions after releasing the lock; never use HEAD
 * or the workspace for historical evidence. Failure does not reject admission. */
export async function captureIntegrationImpact(service:ImpactService|undefined,root:string,result:DeliveryResult,session:DeliverySession,observation?:ImpactObservation):Promise<void>{
    if(!result.parentRevision||!result.revision||result.patchCheck!==true)return;
    const before=revisionSnapshot(result.parentRevision),after=revisionSnapshot(result.revision);
    result.impact=missingImpact(before,after,'Integration impact not yet acquired');
    // Existing progress event makes an interrupted acquisition explicitly missing.
    await session.update?.().catch(()=>{});
    try{result.impact=service?await service(root,before,after,observation):missingImpact(before,after,'No impact service');}
    catch{result.impact=missingImpact(before,after,'Integration impact acquisition failed');}
    await session.update?.().catch(()=>{});
}
