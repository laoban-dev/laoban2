import type {ExecutionContext} from '@laoban/observability';
import type {PatchAccess,PatchServices,DeliveryResult,DeliverySession} from '../index';
import type {Scope} from '../project-scope';
import type {Handover} from './package';
import {handoverMember} from './package';
import {subject,deliveryCommitDetails} from './commit-trailers';
import {reason,errorDetails} from '../diagnostics';
import {deliveryProgressLabel,verificationStart,verificationSuccess,verificationNeedsFooter} from './progress';
import type {DeliveryProgressTask} from './progress';

interface VerificationServices extends Pick<PatchServices,'output'|'error'|'verifyPatch'|'rebaseArchive'> {
    patchAccess:Pick<PatchAccess,'head'|'status'>;
}
export const deliveryFooter=(s:Pick<PatchServices,'output'>,filename:string,commit:string)=>s.output('Patch: '+filename+'\nCommit: '+subject(commit)+'\n');

/** Verify an already committed revision using the live services. */
export async function verifyCommitted(s:VerificationServices,c:ExecutionContext,q:Scope,
    job:{revision:string;filename:string;message:string;task?:DeliveryProgressTask},result:DeliveryResult,session:DeliverySession,beforeHandover?:()=>Promise<void>,compactReceive=false){
    const a=s.patchAccess,{revision,filename,message}=job;
    let sessionId=session.id;
    result.filename=filename;result.revision=revision;result.subject=subject(message);
    if(!result.manifest){
        const details=deliveryCommitDetails(message);
        if(details){
            result.patchKey=details.key;result.message=details.message;
        }
    }
    result.phase=q.dispatch?'check queued':'check running';result.verificationScope='whole-project';await session.update?.();
    const start=await a.head(q.root),startDirty=!!await a.status(q.root);
    const label=deliveryProgressLabel(result,job.task);
    const verification=result.batch?'Shared local check ('+result.batch.members.length+' deliveries)':label;
    s.output(verificationStart(result,label,verification,revision,filename,q.dispatch,compactReceive));
    let failure:unknown;
    let failed=false;
    try{
        // Ordinary check, either locally or on an explicitly enabled environment worker.
        // The worker is offered the integrated revision, not a moving HEAD.
        await s.verifyPatch(c,q.root,id=>{sessionId=id;},session,{delivery:{filename,revision,subject:subject(message),
            ...(result.batch?{batch:result.batch.members}:{}),...(result.manifest?{thread:result.manifest.thread.id,change:result.manifest.change.id,attempt:result.manifest.change.attempt}:{})},deliveryLabel:label,onReport:path=>{result.failureReport=path;},onWorkerDispatch:()=>{result.workerDispatch=true;},
            onWorkerRevision:sha=>{result.workerRevision=sha;},onWorkerAssigned:async worker=>{result.worker=worker;result.phase='check offered';await session.update?.();s.output(compactReceive?label+' → '+worker+'\n':'Verification offered — '+label+' to '+worker+'\n');}},q.dispatch);
    }catch(e){failed=true;failure=e;}
    result.check=!failed;
    const end=await a.head(q.root);
    const headChanged=start!==revision||end!==revision;
    const moved=result.workerDispatch?result.workerRevision!==revision:headChanged||startDirty||!!await a.status(q.root);
    result.headMoved=moved;
    result.checkCompletedAt=c.clock.currentTime().toISOString();
    // The check is finished even if the surrounding delivery or handover is interrupted.
    await session.update?.();
    if(moved)s.output(result.workerDispatch?'Worker did not return definitive revision evidence.\n':(headChanged?'HEAD changed':'Working tree changed')+' before/during '+(result.batch?'shared check':'check')+'; result is not proof for a single revision.\n');
    if(!failed){
        s.output(verificationSuccess(result,verification,moved,compactReceive));
        if(verificationNeedsFooter(moved,compactReceive))deliveryFooter(s,filename,message);
        return;
    }
    result.phase='check failed — handover';await session.update?.();
    s.output(verification+': check FAILED. Commit '+revision+' retained. Fix forward.\n');
    try{
        await beforeHandover?.();
        const note='Verification failed after integration. Investigate the evidence; this failure is not necessarily caused by the delivery. Fix forward with a new change ID.\n'
            +'Project: '+q.project+'\nPatch: '+filename+'\nIntegrated revision: '+revision+'\nHEAD at check start: '+start+'\nHEAD at check end: '+end
            +(result.failureReport?'\nFailure report: '+result.failureReport:'')
            +(result.batch?'\nShared local check includes: '+result.batch.members.map(m=>m.filename+' @ '+m.revision).join(', ')+'\nNo individual patch is established as the cause.':'')
            +'\nArchive contains the current working tree, not a historical checkout.\nCommit message:\n'+message+'\nVerification error:\n'+errorDetails(failure)+'\n';
        const handover:Handover={members:[handoverMember('FOR_AI.md',note)],...(sessionId?{sessionId}:{})};
        const path=await s.rebaseArchive(c,q.root,handover);
        result.archive=path;
        s.output('AI handover ZIP: '+path+'\n'+(result.failureReport?'Upload the failure report first; use the ZIP if source is needed.':'Upload this ZIP to the development conversation.')+'\n');
    }catch(e){s.error('Could not create handover ZIP: '+reason(e)+'\n');}
    deliveryFooter(s,filename,message);
    throw failure;
}
