import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,reportOutcome} from '@laoban/command-support';
import type {GlobalOptions,ClipboardWriter} from '@laoban/command-support';
import {isDocumentObject} from '@laoban/config-discovery';
import type {ExecutionContext,Output} from '@laoban/observability';
import type {ScriptInvocationEvidence} from '@laoban/command-script';
import type {SessionHistoryRecord} from '@laoban/session';
import {historyTable,compileSessionQuery} from '@laoban/command-history';
import {verificationEvidence,rebaseEvidence,unresolvedVerification} from './attention';
import type {VerificationState} from './attention';
import {loadTaskInit,taskHandover,taskId} from './task-init';
import {allocatePatchId,parsePatchIds,legacyNumbers,nextPatchId} from './patch-ids';
import {taskPatches,resolutionActivities,resolutionLinks,resolutionSummary} from './task-activity';
import type {ResolutionResult,ResolutionActivity,ResolutionLink,TaskPatch} from './task-activity';
import {attentionActions,actionHeadings,canResolve,nextAction,itemTask} from './attention-actions';
import {recentRecoveries,recoveryStatus} from './recent-recoveries';
import {planResolution} from './planner/resolution-planner';
import {revisionAncestry} from './planner/history';
import {standaloneCheckAttention} from './planner/check-attention';
import {projectVerification} from './planner/status-verification';
import {describeFailure} from './planner/format-plan';
import {taskOverview,formatTaskOverview,messageRows,compactPatchName} from './task-overview';

import {parseManifest,logicalKey,sameLogicalChange} from './delivery/manifest';
import type {ChangeManifest,ResolutionReference} from './delivery/manifest';
import {sha,id,nonblank,positive} from './delivery/validation';
import {commitMessage,commitTrailers,containsChange,containsSupersession,subject,deliveryCommitDetails} from './delivery/commit-trailers';
import {decodeUtf8} from './delivery/package';
import type {Package,Member,Handover} from './delivery/package';
import {parseReceipt} from './delivery/receipt';
import type {Receipt} from './delivery/receipt';

import {scope} from './project-scope';
import type {Scope,ScopeAccess,ScopeServices} from './project-scope';
import {threadViews,saveThread} from './threads/registry';
import type {ThreadWriter,ThreadRecord,CheckState} from './threads/registry';
import {changeThread} from './threads/lifecycle';
import {discover} from './inbox/discovery';
import type {Discovered} from './inbox/discovery';
import {scan} from './inbox/applicability';
import type {InboxAccess,InboxServices} from './inbox/applicability';
import {relevant,eligibleDeliveries,selectDelivery,groupArrivals} from './inbox/decisions';
import {show} from './inbox/presentation';
import {requestedRebase,annotateRequestedRebases,rebaseRequestMessage} from './inbox/recorded-rebases';
import {reason,errorDetails} from './diagnostics';
import {localVerificationBatch} from './delivery/local-batch';
import {batchLabel} from './delivery/verification-batch';
import {captureIntegrationImpact} from './evidence/integration';
import type {PlannerEvidence} from './evidence/contract';
import type {ImpactService,ImpactComparison} from '@laoban/module-discovery';
import type {VerificationBatch} from './delivery/verification-batch';

export {parseManifest} from './delivery/manifest';
export type {ChangeManifest} from './delivery/manifest';
export {commitMessage,containsChange,containsSupersession} from './delivery/commit-trailers';
export {parsePackage} from './delivery/package';
export type {Handover} from './delivery/package';

export type {ThreeWayPatch} from './inbox/candidate';
export interface PatchAccess extends ScopeAccess,InboxAccess,ThreadWriter {
    fileName(path:string):string;
    tree(root:string):Promise<string>;idle(root:string):Promise<void>;
    apply(root:string,patch:Uint8Array):Promise<void>;
    readPatchIds(root:string):Promise<unknown>;writePatchIds(root:string,registry:unknown):Promise<void>;
    writeReceipt(root:string,receipt:Receipt):Promise<void>;clearReceipt(root:string):Promise<void>;
    lock<T>(root:string,work:()=>Promise<T>):Promise<T>;
    recordCheck(root:string,revision:string,state:CheckState):Promise<void>;
    isAncestor(root:string,ancestor:string,descendant:string):Promise<boolean>;
    revisionHistory?(root:string,sha:string):Promise<RevisionHistory>;
    commitInfo(root:string,sha:string):Promise<{parents:readonly string[];message:string}>;
    threadDelta(root:string,thread:string):Promise<{revision:string;head:string;commits:string;files:string}>;
    commitTree(root:string,sha:string):Promise<string>;discard(root:string):Promise<void>;commit(root:string,message:string):Promise<string>;tag(root:string,thread:string,sha:string):Promise<void>;
}
export type DeliveryPhase='integrating'|'rebase handover'|'check queued'|'check running'|'check offered'|'check failed — handover'|'check deferred';
export interface DeliveryResult {
    phase?:DeliveryPhase;worker?:string;patchNumber?:number;patchKey?:string;batch?:VerificationBatch;
    parentRevision?:string;impact?:ImpactComparison;verificationScope?:'whole-project';
    filename?:string;revision?:string;patchCheck?:boolean;check?:boolean;headMoved?:boolean;workerRevision?:string;workerDispatch?:boolean;
    manifest?:ChangeManifest;archive?:string;subject?:string;message?:string;failureReport?:string;integration?:'direct'|'three-way';
}
export type DeliveryAction='receive'|'verify'|'commit';
export interface DeliverySession {readonly id:string;readonly rootCommand:string;update?():Promise<void>}
export interface DeliveryHistoryRecord extends SessionHistoryRecord {readonly liveDelivery?:Record<string,unknown>;readonly active?:boolean}
export interface PatchServices extends ScopeServices,InboxServices {
    readonly patchAccess:PatchAccess;readonly output:Output;
    readonly impactService?:ImpactService;
    readonly verifyPatch:(context:ExecutionContext,root:string,onSession:(id:string)=>void,parentSession:DeliverySession,failureContext?:ScriptInvocationEvidence,forceWorker?:boolean)=>Promise<void>;
    readonly recordDelivery:(root:string,action:DeliveryAction,result:DeliveryResult,work:(session:DeliverySession)=>Promise<void>)=>Promise<void>;
    readonly copyToClipboard?:ClipboardWriter;
    readonly recordResolution:(root:string,result:ResolutionResult,work:(session:string)=>Promise<void>)=>Promise<void>;
    readonly readDeliverySessions:(root:string,project?:string)=>Promise<readonly DeliveryHistoryRecord[]>;
    readonly persistLegacyPatchNumbers:(root:string,history:readonly TaskPatch[])=>Promise<void>;
    readonly readPlannerEvidence?:(root:string,project:string,records?:readonly DeliveryHistoryRecord[])=>Promise<PlannerEvidence>;
    readonly deliveryHistory:(root:string,options:{all?:boolean;last?:string;failed?:boolean;json?:boolean},project:string)=>Promise<string>;
    readonly rebaseArchive:(context:ExecutionContext,root:string,handover?:Handover)=>Promise<string>;
}
type Options={directory?:string;file?:string;json?:boolean;all?:boolean;full?:boolean;fullMessage?:boolean;deferCheck?:boolean;last?:string;failed?:boolean};
const changedOnlyInIndex=(status:string)=>status.split('\0').filter(Boolean).every(e=>/^[AMDRCT]  /.test(e));
async function assertPending(s:PatchServices,q:Scope,r:Receipt){
    const a=s.patchAccess;await a.idle(q.root);
    if(r.manifest.project!==q.project||r.head!==await a.head(q.root)||r.tree!==await a.tree(q.root)||
        !changedOnlyInIndex(await a.status(q.root)))throw Error('Pending delivery no longer matches HEAD, staged tree, or working tree; commit refused');
}
type VerificationJob={readonly kind:'verify';readonly revision:string;readonly filename?:string;readonly message?:string};
type RebaseJob={readonly kind:'rebase';readonly revision:string;readonly pkg:Package;readonly problem?:string;readonly conflicts?:readonly string[]};
type AfterTransaction=VerificationJob|RebaseJob|undefined;
const handoverMember=(name:string,text:string):Member=>({path:'.laoban/handover/'+name,bytes:new TextEncoder().encode(text)});
// Legacy receipts predate the stored filename. Recover it only from a
// uniquely matching delivery (including the commit's change/attempt trailers).
async function verificationFilename(s:PatchServices,q:Scope,commit:string,filename?:string){
    if(filename)return filename;
    try{
        const matches=(await discover(s,q,{})).filter(d=>d.pkg&&d.pkg.manifest.project===q.project&&commitMessage(d.pkg).trim()===commit.trim());
        if(matches.length===1)return s.patchAccess.fileName(matches[0]!.path);
    }catch{/* An unavailable inbox cannot prevent an ordinary check. */}
    return 'Unknown (original delivery not available)';
}
const deliveryFooter=(s:PatchServices,filename:string,commit:string)=>s.output('Patch: '+filename+'\nCommit: '+subject(commit)+'\n');
async function checkCommitted(s:PatchServices,c:ExecutionContext,q:Scope,job:VerificationJob,result:DeliveryResult,session:DeliverySession,beforeHandover?:()=>Promise<void>){
    const a=s.patchAccess,{revision}=job;
    const message=job.message??(await a.commitInfo(q.root,revision)).message;
    const filename=await verificationFilename(s,q,message,job.filename);
    let sessionId=session.id;
    result.filename=filename;result.revision=revision;result.subject=subject(message);
    if(!result.manifest){
        const details=deliveryCommitDetails(message);
        if(details){
            result.patchKey=details.key;result.message=details.message;
        }
    }
    result.phase=q.dispatch?'check queued':'check running';result.verificationScope='whole-project';await session.update?.();
    await a.recordCheck(q.root,revision,'pending');
    const start=await a.head(q.root);
    s.output('Running laoban check — '+filename+'\n');
    let failure:unknown;
    let failed=false;
    try{
        // Ordinary check, either locally or on an explicitly enabled environment worker.
        // The worker is offered the integrated revision, not a moving HEAD.
        await s.verifyPatch(c,q.root,id=>{sessionId=id;},session,{delivery:{filename,revision,subject:subject(message),
            ...(result.batch?{batch:result.batch.members}:{}),...(result.manifest?{thread:result.manifest.thread.id,change:result.manifest.change.id,attempt:result.manifest.change.attempt}:{})},onReport:path=>{result.failureReport=path;},onWorkerDispatch:()=>{result.workerDispatch=true;},
            onWorkerRevision:sha=>{result.workerRevision=sha;},onWorkerAssigned:async worker=>{result.worker=worker;result.phase='check offered';await session.update?.();}},q.dispatch);
    }catch(e){failed=true;failure=e;}
    result.check=!failed;
    const end=await a.head(q.root);
    const moved=result.workerDispatch?result.workerRevision!==revision:start!==revision||end!==revision||!!result.batch&&!!await a.status(q.root);
    result.headMoved=moved;
    await a.recordCheck(q.root,revision,moved?'inconclusive':failed?'failed':'passed');
    if(moved)s.output(result.workerDispatch?'Worker did not return definitive revision evidence.\n':result.batch?'HEAD or working tree changed before/during shared check; result is not proof for a single revision.\n':'HEAD changed before/during check; result is not proof for a single revision.\n');
    if(!failed){s.output('Delivery integrated; check PASSED.\n');deliveryFooter(s,filename,message);return;}
    result.phase='check failed — handover';await session.update?.();
    s.output('Delivery integrated; check FAILED. Commit '+revision+' retained. Fix forward.\n');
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
async function deferVerification(s:PatchServices,result:DeliveryResult,session:DeliverySession){
    result.phase='check deferred';await session.update?.();
    s.output('Verification deferred; committed revision retained.\n');
}
async function afterTransaction(s:PatchServices,c:ExecutionContext,q:Scope,job:AfterTransaction,result:DeliveryResult,session:DeliverySession,full=false,beforeHandover?:()=>Promise<void>){
    if(!job)return;
    if(job.kind==='verify')return checkCommitted(s,c,q,job,result,session,beforeHandover);
    result.phase='rebase handover';await session.update?.();
    const {pkg:p,revision,problem,conflicts}=job;
    // Package the live tree after releasing the transaction lock.
    const handover:Handover={members:[
        handoverMember('FOR_AI.md','Patch does not apply. Rebase against the source in this review archive. Keep project, thread and change IDs and the supersedes and resolves lists; increment attempt.\nPatch: '+s.patchAccess.fileName(p.path)+'\nSession: '+session.id+'\nRevision at applicability failure: '+revision+(conflicts?.length?'\nUnresolved files:\n'+conflicts.join('\n'):'')+'\nApplicability and merge errors:\n'+problem+'\n'),
        handoverMember('change.yaml',JSON.stringify(p.manifest,null,2)+'\n'),handoverMember('commit.txt',p.message),
        {path:'.laoban/handover/change.patch',bytes:p.patch}
    ]};
    const path=await s.rebaseArchive(c,q.root,handover);
    result.archive=path;
    s.output('REBASE REQUIRED — patch does not apply.\nReview archive: '+path+'\n'+
        'Request rebase: '+p.manifest.thread.id+'/'+p.manifest.change.id+'; increment attempt to '+(p.manifest.change.attempt+1)+'.\n');
    if(conflicts?.length)s.output('Unresolved files: '+conflicts.join(', ')+'\n');
    else s.output('Automatic merge unavailable; see review archive for Git diagnostics.\n');
    if(full)s.output('Current Git SHA: '+revision+'\nPrevious base: '+(p.manifest.baseRevision??p.manifest.baseSnapshot)+'\nApplicability errors:\n'+problem+'\n');
    deliveryFooter(s,s.patchAccess.fileName(p.path),p.message);
    throw Error('Patch does not apply; working tree unchanged');
}
async function reservePatchId(s:PatchServices,q:Scope,key:string,result:DeliveryResult,session?:DeliverySession){
    const saved=parsePatchIds(await s.patchAccess.readPatchIds(q.root));
    const records=await s.readDeliverySessions(q.root,q.project);
    const history=taskPatches(records.filter(r=>r.session!==session?.id),parseManifest,q.project);
    const allocated=allocatePatchId(saved,history,records.length,key);
    // Do not discard the old mapping until all retained assignments are
    // durably recorded. Retrying a partially migrated registry is harmless.
    if(!saved||legacyNumbers(saved))await s.persistLegacyPatchNumbers(q.root,history);
    if(!saved||legacyNumbers(saved)||saved.next!==allocated.counter.next)await s.patchAccess.writePatchIds(q.root,allocated.counter);
    result.patchNumber=allocated.number;
}
/** A fresh receive can migrate even with no eligible ZIP. Status stays read-only. */
async function migratePatchIds(s:PatchServices,q:Scope){
    const a=s.patchAccess;
    if(!legacyNumbers(parsePatchIds(await a.readPatchIds(q.root))))return;
    await a.lock(q.root,async()=>{
        const saved=parsePatchIds(await a.readPatchIds(q.root));
        if(!legacyNumbers(saved))return;
        const records=await s.readDeliverySessions(q.root,q.project);
        const history=taskPatches(records,parseManifest,q.project);
        const next=nextPatchId(saved,history,records.length);
        if(!positive(next))throw Error('Patch identity registry exhausted');
        await s.persistLegacyPatchNumbers(q.root,history);
        await a.writePatchIds(q.root,{version:1,next});
    });
}
async function integrate(s:PatchServices,c:ExecutionContext,q:Scope,r:Receipt,result:DeliveryResult,full=false,session?:DeliverySession){
    const a=s.patchAccess;
    const recovering=result.patchNumber===undefined;
    if(recovering)await reservePatchId(s,q,logicalKey(r.manifest),result,session);
    result.filename=a.fileName(r.path);result.manifest=r.manifest;result.subject=subject(r.message);result.message=r.message;
    if(recovering)await session?.update?.();
    const thread=(await threadViews(a,q.root)).find(t=>t.id===r.manifest.thread.id);
    if(thread?.state==='closed')throw Error('Thread is closed; reopen it before recovering the delivery');
    let committed=await a.head(q.root);
    if(committed===r.head){
        await assertPending(s,q,r);
        const messages=(await a.history(q.root,r.manifest.change.id,r.manifest.thread.id)).map(entry=>entry.message);
        if(containsChange(messages,r.manifest))throw Error('Delivery already integrated');
        if(containsSupersession(messages,r.manifest))throw Error('Delivery superseded by an integrated delivery');
        committed=await a.commit(q.root,commitMessage(r));
    }else await a.idle(q.root);
    const info=await a.commitInfo(q.root,committed);
    if(info.parents.length!==1||info.parents[0]!==r.head||info.message.trim()!==commitMessage(r).trim())throw Error('HEAD is not the exact pending delivery commit; inspect before advancing thread');
    if(await a.commitTree(q.root,committed)!==r.tree||await a.tree(q.root)!==r.tree||await a.status(q.root))throw Error('Commit completed at '+committed+' but workspace/index changed; inspect before advancing thread');
    result.revision=committed;result.parentRevision=r.head;
    await a.tag(q.root,r.manifest.thread.id,committed);
    const record:ThreadRecord={id:r.manifest.thread.id,title:thread?.title===thread?.id?r.manifest.thread.title:thread?.title??r.manifest.thread.title,state:'active',deliveryFile:a.fileName(r.path),check:{revision:committed,state:'pending'}};
    await saveThread(a,q.root,record);
    await a.clearReceipt(q.root);
    result.patchCheck=true;
    s.output('Committed '+committed+'\n');if(full)s.output('Thread: laoban/thread/'+r.manifest.thread.id+'\n');
    return {kind:'verify',revision:committed,filename:a.fileName(r.path)} as const;
}
async function receive(s:PatchServices,c:ExecutionContext,q:Scope,o:Options,found:readonly Discovered[],result:DeliveryResult,session?:DeliverySession):Promise<AfterTransaction>{
    const a=s.patchAccess;
    await a.idle(q.root);
    const interrupted=parseReceipt(await a.readReceipt(q.root));
    if(interrupted){if(o.file)throw Error('Interrupted delivery pending; run patch receive without --file to recover');s.output('Recovering interrupted delivery\n');return integrate(s,c,q,interrupted,result,o.full,session);}
    if(await a.status(q.root))throw Error('Working tree or index is not clean; no delivery applied');
    const rows=await scan(s,q,o,found),eligible=eligibleDeliveries(rows);
    const historical=rows.filter(r=>['already-applied','likely-applied'].includes(r.state));
    if(historical.length)show(s,historical,o);
    if(!eligible.length){const remaining=relevant(rows,o).filter(r=>!['already-applied','likely-applied'].includes(r.state));if(remaining.length||!historical.length)show(s,remaining,o);if(rows.some(r=>!['committed','wrong-project','superseded','already-applied','likely-applied'].includes(r.state))||o.file&&!rows.some(r=>['committed','superseded','already-applied','likely-applied'].includes(r.state)))throw Error('No eligible delivery');return;}
    const row=selectDelivery(eligible,o.file)!,p=row.pkg!;
    await reservePatchId(s,q,logicalKey(p.manifest),result,session);
    result.filename=a.fileName(p.path);result.patchCheck=row.state==='new';result.manifest=p.manifest;result.subject=subject(p.message);result.message=p.message;result.phase='integrating';
    await session?.update?.();
    s.output('Receiving '+a.fileName(p.path)+'\nCommit: '+subject(p.message)+'\n');
    if(o.full){s.output('File: '+p.path+'\nProject: '+p.manifest.project+'\nThread: '+p.manifest.thread.id+' ('+p.manifest.thread.title+')\nChange: '+p.manifest.change.id+' #'+p.manifest.change.attempt+'\nPackage valid\n');s.output(row.threadState==='unknown'?'New development thread; will register on successful commit\n':'Known active thread\n');}
    if(q.head!==await a.head(q.root)||await a.status(q.root))throw Error('Repository changed during delivery inspection');
    if(row.alreadyPresent?.length){s.output('Already present: '+row.alreadyPresent.length+' file(s).\n');if(o.full)s.output(row.alreadyPresent.join('\n')+'\n');}
    if(row.state==='conflict')return {kind:'rebase',revision:q.head,pkg:p,...(row.reason?{problem:row.reason}:{}),...(row.conflicts?{conflicts:row.conflicts}:{})};
    if(o.full&&p.manifest.baseRevision!==q.head)s.output('Delivery baseline differs or is unknown; patch applicability checked against '+q.head+'\n');
    // Use the delta proven against this exact HEAD, not the original conflicting
    // patch. Commit through the same receipt and transaction as direct delivery.
    await a.apply(q.root,row.merged?.patch??p.patch);
    const tree=await a.tree(q.root);
    if(row.merged&&tree!==row.merged.tree)throw Error('Staged tree differs from the verified three-way merge; inspect before committing');
    result.integration=row.merged?'three-way':'direct';
    if(row.merged)s.output('Concurrent changes merged automatically.\n');
    if(tree===await a.commitTree(q.root,q.head))throw Error('Delivery produced no staged change');
    const r:Receipt={version:1,manifest:p.manifest,path:p.path,message:p.message,head:q.head,tree,phase:'applied'};
    await a.writeReceipt(q.root,r);
    if(o.full)s.output('Applied '+p.manifest.thread.id+'/'+p.manifest.change.id+'\n');
    return integrate(s,c,q,r,result,o.full,session);
}
/** One intake snapshot, oldest arrival first. Every actual applicability check
 * is repeated against HEAD inside its own transaction. Local checks are batched;
 * committed-revision worker checks can overlap both intake and other checks. */
async function receiveBatch(s:PatchServices,c:ExecutionContext,q:Scope,o:Options,found:readonly Discovered[]){
    const a=s.patchAccess;
    const records=await s.readDeliverySessions(q.root,q.project);
    const rebases=rebaseEvidence(records,parseManifest);
    const {groups,invalid}=groupArrivals(found,q.project);
    for(const entry of invalid)show(s,[entry],o);
    const scheduled:Promise<void>[]=[];
    const failures:unknown[]=[];
    const local=localVerificationBatch();
    let closeIntake!:()=>void;
    const intakeComplete=new Promise<void>(resolve=>{closeIntake=resolve;});
    let integrated=0,rebased=0,attempted=0,previousRebases=0;
    // Treat a failure before a Git transaction completed as terminal for intake;
    // the recovery receipt/working tree may need human intervention.
    const launch=async(entries:readonly Discovered[])=>{
        const result:DeliveryResult={phase:'integrating'};
        let signal!: (job:AfterTransaction|undefined)=>void;
        const transactionDone=new Promise<AfterTransaction|undefined>(resolve=>{signal=resolve;});
        let transactionFinished=false;
        const done=s.recordDelivery(q.root,'receive',result,async session=>{
            const job=await a.lock(q.root,async()=>{
                const current={...q,head:await a.head(q.root)};
                return receive(s,c,current,o,entries,result,session);
            });
            transactionFinished=true;
            await captureIntegrationImpact(s.impactService,q.root,result,session);
            if(job?.kind==='verify'&&o.deferCheck){
                signal(job);await deferVerification(s,result,session);return;
            }
            if(!q.dispatch&&job?.kind==='verify'){
                const joined=local.join({revision:job.revision,filename:job.filename??result.filename!,result,session});
                signal(job);await joined;return;
            }
            signal(job);
            await afterTransaction(s,c,q,job,result,session,o.full,q.dispatch?()=>intakeComplete:undefined);
        }).catch(error=>{failures.push(error);}).finally(()=>{if(!transactionFinished)signal(undefined);});
        scheduled.push(done);
        const job=await transactionDone;
        if(!transactionFinished){await done;return false;}
        if(job?.kind==='verify')integrated++;
        if(job?.kind==='rebase')rebased++;
        // Rebase ZIP acquisition is outside the lock, but finish it before
        // this batch changes HEAD again. Local checks start after intake.
        if(job?.kind!=='verify'||o.deferCheck)await done;
        return true;
    };
    try{
        // Recover a pending receipt independently of whether its download exists.
        if(parseReceipt(await a.readReceipt(q.root))){attempted++;if(!await launch([]))return;}
        for(const entries of groups.values()){
            const m=entries[0]!.pkg!.manifest;
            const messages=(await a.history(q.root,m.change.id,m.thread.id)).map(e=>e.message);
            if(containsChange(messages,m)||containsSupersession(messages,m))continue;
            const previous=requestedRebase(rebases,m);
            if(previous){previousRebases++;s.output('REBASE ALREADY REQUESTED  '+a.fileName(entries[0]!.path)+'\n'+rebaseRequestMessage(previous.session));continue;}
            // An already-closed task or ambiguous duplicate must not prevent
            // independent work. A dirty tree or receipt, however, is unsafe.
            attempted++;
            const ok=await launch(entries);
            if(!ok&&(await a.readReceipt(q.root)||await a.status(q.root)))break;
        }
        if(!attempted&&!previousRebases)s.output('No actionable delivery packages found\n');
    }finally{
        closeIntake();
        if(!q.dispatch&&!o.deferCheck)await local.verify(async()=>!await a.readReceipt(q.root)&&!await a.status(q.root),
            m=>checkCommitted(s,c,q,{kind:'verify',revision:m.revision,filename:m.filename},m.result,m.session),s.output);
        await Promise.all(scheduled);
        if(attempted>1)s.output('Batch: '+integrated+' integrated, '+rebased+' rebase required, '+failures.length+' unsuccessful delivery session(s).\n');
        if(failures.length)throw failures[0];
    }
}
async function pending(s:PatchServices,c:ExecutionContext,q:Scope,action:'verify'|'commit'|'discard',result:DeliveryResult,session?:DeliverySession):Promise<AfterTransaction>{
    const a=s.patchAccess,r=parseReceipt(await a.readReceipt(q.root));
    if(action==='verify'){
        if(r)throw Error('Interrupted delivery pending; recover with patch receive before checking');
        const matches=(await threadViews(a,q.root)).filter(t=>t.revision===q.head&&t.check?.revision===q.head);
        if(matches.length!==1)throw Error('HEAD is not a uniquely identified delivery revision; run laoban check');
        const info=await a.commitInfo(q.root,q.head),details=deliveryCommitDetails(info.message);
        if(details){
            await reservePatchId(s,q,details.key,result,session);
            result.patchKey=details.key;result.filename=matches[0]!.deliveryFile??'Unknown (original delivery not available)';
            result.revision=q.head;result.subject=subject(info.message);result.message=details.message;
            await session?.update?.();
        }
        return {kind:'verify',revision:q.head,message:info.message,...(matches[0]!.deliveryFile?{filename:matches[0]!.deliveryFile}:{})};
    }
    if(!r)throw Error('No pending delivery');
    if(action==='commit')return integrate(s,c,q,r,result,false,session);
    await assertPending(s,q,r);
    await a.discard(q.root);
    await a.clearReceipt(q.root);
    s.output('Discarded only the pending delivery; HEAD unchanged\n');
}
export interface AttentionItem {
    thread?:string|undefined;title?:string|undefined;change?:string|undefined;attempt?:number|undefined;filename:string;state:string;
    revision?:string|undefined;session?:string|undefined;archive?:string|undefined;failureReport?:string|undefined;subject?:string|undefined;message?:string|undefined;reason?:string|undefined;
    deliverySession?:string|undefined;checkedRevision?:string|undefined;candidateNumbers?:number[]|undefined;failureScopes?:readonly string[]|undefined;
    number?:number|undefined;key?:string|undefined;batch?:VerificationBatch|undefined;resolution?:ResolutionActivity|undefined;responses?:ResolutionLink[]|undefined;inspectSession?:string|undefined;correctionNumber?:number|undefined;
}
async function attention(s:PatchServices,q:Scope){
    const a=s.patchAccess;
    const [records,threads,receipt,revisionHistory]=await Promise.all([
        s.readDeliverySessions(q.root,q.project),threadViews(a,q.root),a.readReceipt(q.root).then(parseReceipt),a.revisionHistory?.(q.root,q.head)]);
    const ancestry=revisionHistory&&revisionAncestry(revisionHistory);
    const reachable=ancestry?.ancestors(q.head);
    // A single revision snapshot replaces the per-pair merge-base processes.
    const ancestor=async(x:string,y:string)=>ancestry&&revisionHistory?.complete&&reachable?.has(y)?
        ancestry.contains(x,y):a.isAncestor(q.root,x,y);
    const rebases=rebaseEvidence(records,parseManifest);
    const [candidates,normalised]=await Promise.all([
        scan(s,q,{},undefined,revisionHistory?.commits?{history:revisionHistory.commits,threads,rebases:rebases.map(r=>r.manifest)}:undefined),
        revisionHistory&&s.readPlannerEvidence?.(q.root,q.project,records)]);
    const plan=normalised&&revisionHistory?planResolution(normalised,revisionHistory):undefined;
    const commits=new Map(revisionHistory?.commits?.map(c=>[c.revision,c.message]));
    const history=taskPatches(records,parseManifest,q.project).map(p=>{
        const raw=p.revision?commits.get(p.revision):undefined;
        const message=p.message??(raw?deliveryCommitDetails(raw)?.message??raw:undefined);
        return {...p,message,subject:p.subject??(message?subject(message):undefined)};
    }),resolutions=resolutionActivities(records);
    const historyNumbers=new Map(history.map(p=>[p.key,p.number] as const));
    const threadDeliveries=new Map(threads.flatMap(t=>{
        const raw=t.revision?commits.get(t.revision):undefined,details=raw?deliveryCommitDetails(raw):undefined;
        if(!details||details.thread!==t.id||!t.deliveryFile)return [];
        return [[t.id,{...details,filename:t.deliveryFile,number:historyNumbers.get(details.key)}] as const];
    }));
    const evidence=verificationEvidence(records);
    // Existing thread verification metadata remains useful after session pruning.
    // Prefer actual session evidence whenever it is available for that revision.
    for(const t of threads)if(t.check&&t.check.state!=='pending'&&!evidence.some(e=>e.revision===t.check!.revision)){
        evidence.push({revision:t.check.revision,state:t.check.state,filename:t.deliveryFile,thread:t.id});
    }
    const legacyNeeded=!plan||!plan.headSession||evidence.some(e=>!e.session);
    const legacy=legacyNeeded?await unresolvedVerification(evidence,q.head,ancestor):{current:'unverified' as const,rows:[]};
    const verification=plan&&normalised?projectVerification(plan,normalised,evidence,legacy):legacy;

    const items:AttentionItem[]=[];
    const byManifest=(m:ChangeManifest)=>({thread:m.thread.id,title:threads.find(t=>t.id===m.thread.id)?.title??m.thread.title,change:m.change.id,attempt:m.change.attempt});
    const plannedRebases=plan&&new Set([...plan.rebases,...plan.ignoredRebases].map(r=>r.session));
    const active:{manifest:ChangeManifest;session:string}[]=[];
    for(const record of records){
        const live=record.liveDelivery;
        if(!live||typeof live.filename!=='string')continue;
        let m:ChangeManifest|undefined;
        try{m=parseManifest(live.manifest);}catch{/* recovery can predate a manifest */}
        if(m&&m.project!==q.project)continue;
        if(plan?.verified.some(d=>d.session===record.session))continue;
        if(m)active.push({manifest:m,session:record.session});
        items.push({...(m?byManifest(m):{}),filename:live.filename,session:record.session,
            revision:sha(live.revision)?live.revision:undefined,state:typeof live.phase==='string'?live.phase:'integrating',
            subject:typeof live.subject==='string'?live.subject:undefined,message:typeof live.message==='string'?live.message:undefined,reason:typeof live.worker==='string'?'Worker: '+live.worker:undefined,
            failureReport:typeof live.failureReport==='string'?live.failureReport:undefined});
    }
    for(const c of candidates){
        if(['committed','superseded','wrong-project','already-applied','applied'].includes(c.state))continue;
        const m=c.manifest;if(m&&active.some(r=>sameLogicalChange(r.manifest,m)&&r.manifest.change.attempt===m.change.attempt))continue;
        const e=m&&rebases.find(r=>sameLogicalChange(r.manifest,m)&&r.manifest.change.attempt===m.change.attempt);
        items.push({filename:a.fileName(c.path),state:e?.archive?'rebase required':c.state==='new'?'ready':c.state==='conflict'?'rebase required':c.state,
            ...(m?byManifest(m):{}),subject:c.subject,message:c.pkg?.message,reason:c.reason?.split(/\r?\n/)[0],
            ...(e?.archive?{session:e.session,archive:e.archive}:{})});
    }
    // A rebase request survives Downloads cleanup. Resolve only by reachable
    // Git trailers or an observed newer attempt, never by matching filenames.
    const seen=new Set<string>();
    for(const r of rebases){
        const m=r.manifest,key=logicalKey(m);if(m.project!==q.project||seen.has(key)||plannedRebases&&!plannedRebases.has(r.session))continue;seen.add(key);
        if(active.some(c=>sameLogicalChange(c.manifest,m)&&c.manifest.change.attempt>=m.change.attempt)||candidates.some(c=>c.manifest&&sameLogicalChange(c.manifest,m)&&c.manifest.change.attempt>=m.change.attempt&&c.state!=='wrong-project'))continue;
        const messages=(revisionHistory?.commits??await a.history(q.root,m.change.id,m.thread.id)).map(e=>e.message);
        if(containsChange(messages,m)||containsSupersession(messages,m))continue;
        items.push({...byManifest(m),filename:r.filename,state:'rebase required',session:r.session,archive:r.archive,subject:r.subject});
    }
    for(const e of verification.rows){
        if(e.state==='failed'&&e.session&&!e.filename&&!e.batch){
            items.push(...standaloneCheckAttention(e,plan,history));continue;
        }
        if(items.some(i=>i.revision===e.revision))continue;
        const thread=threads.find(t=>t.revision===e.revision);
        // Historical delivery sessions predate stored thread identity; read the
        // exact integrated commit, not a subject match.
        const message=commits.get(e.revision)??(await a.commitInfo(q.root,e.revision)).message;
        const trailers=commitTrailers(message);
        const trailer=trailers.find(line=>line.startsWith('Development-Thread: '))?.slice('Development-Thread: '.length);
        const change=trailers.find(line=>line.startsWith('Change-Id: '))?.slice('Change-Id: '.length);
        const attempt=Number(trailers.find(line=>line.startsWith('Change-Attempt: '))?.slice('Change-Attempt: '.length));
        const checkedSession=e.batch?.session??e.session;
        const uncertain=e.state==='failed'&&checkedSession&&plan?.failures.some(f=>f.failure.stable&&
            f.observedSessions.includes(checkedSession)&&f.actionability==='insufficient-evidence');
        items.push({...(uncertain?{inspectSession:checkedSession}:{}),thread:e.thread??thread?.id??trailer,title:thread?.title??threads.find(t=>t.id===(e.thread??trailer))?.title,filename:uncertain&&!e.filename?'laoban check':e.filename??thread?.deliveryFile??'laoban check',
            change,attempt:positive(attempt)?attempt:undefined,revision:e.revision,state:e.state==='failed'?'check failed':e.state==='inconclusive'?'check inconclusive':'check required',
            session:e.session,archive:e.archive,failureReport:e.failureReport,subject:e.subject??subject(message),batch:e.batch});
    }
    for(const t of threads)if(t.check?.state==='pending'&&t.revision&&await ancestor(t.revision,q.head)&&
        !items.some(i=>i.revision===t.revision)&&!plan?.verified.some(i=>i.revision===t.revision)&&verification.current!=='passed'){
        const last=threadDeliveries.get(t.id);
        items.push({thread:t.id,title:t.title,filename:t.deliveryFile??'laoban check',revision:t.revision,state:'check pending',
            change:last?.change,attempt:last?.attempt,message:last?.message,subject:last?subject(last.message):undefined});
    }
    if(receipt&&!active.some(r=>sameLogicalChange(r.manifest,receipt.manifest)))items.unshift({...byManifest(receipt.manifest),filename:a.fileName(receipt.path),state:'interrupted — receive to recover',subject:subject(receipt.message),message:receipt.message});
    const headThread=threads.find(t=>t.check?.revision===q.head);
    const current:VerificationState=verification.current==='unverified'?(headThread?.check?.state??'unverified'):verification.current;
    // The view is only a snapshot. Never call a changed HEAD green.
    const dirty=!!await a.status(q.root);
    const stable=await a.head(q.root)===q.head;
    const currentStatus=stable&&!dirty?current:'inconclusive';
    for(const i of items){
        const key=i.thread&&i.change?i.thread+'/'+i.change:undefined;
        const row=i.inspectSession&&!i.thread?undefined:history.find(r=>r.session===(i.deliverySession??i.session))??history.find(r=>key&&r.key===key)??history.find(r=>i.revision&&r.revision===i.revision);
        if(row){
            i.number=row.number;i.key=row.key;if(!i.checkedRevision)i.batch??=row.batch;
            const delivery=row.manifest?row:history.find(p=>p.manifest&&p.key===row.key&&p.revision===row.revision)??row;
            i.deliverySession??=delivery.session;
            if(i.filename==='laoban check'&&!i.inspectSession)i.filename=delivery.filename;
        }
        // A request is specific to a failed attempt/check session. A replacement
        // or a later failed check is new evidence and must demand attention again.
        const matches=resolutions.filter(r=>r.targetSession===i.session&&r.key===i.key&&r.number===i.number);
        i.resolution=matches.find(r=>r.ignored)??matches[0];
    }
    const rawLinks=await resolutionLinks(history,resolutions,candidates.flatMap(c=>c.manifest&&c.manifest.project===q.project&&
        !['committed','superseded','wrong-project','already-applied','applied','invalid'].includes(c.state)?
        [{manifest:c.manifest,filename:a.fileName(c.path),state:c.state}]:[]),evidence,revision=>ancestor(revision,q.head));
    const links=rawLinks.map(l=>{
        const correction=plan?.corrections.find(c=>c.target.session===l.target.session&&c.target.key===l.target.key&&
            c.target.number===l.target.number&&c.response.session===l.response.session);
        return correction?.proof?{...l,state:'verified',proof:correction.proof}:l;
    });
    for(const i of items){
        i.responses=links.filter(l=>l.target.session===i.session&&l.target.key===i.key);
        const correction=plan?.corrections.find(c=>c.target.session===i.session&&c.target.key===i.key&&c.target.number===i.number);
        if(correction)i.correctionNumber=correction.response.number;
    }
    // Only explicit, verified corrective deliveries close historical failures.
    // A received or failed correction must never conceal an unresolved conflict.
    const order=new Map(history.map((p,index)=>[p.session,index] as const));
    const rank=(i:AttentionItem)=>order.get(i.deliverySession??i.session??'')??Number.MAX_SAFE_INTEGER;
    const outstanding=items.filter(i=>!i.responses?.some(l=>l.state==='verified')).sort((a,b)=>rank(a)-rank(b));
    return {project:q.project,revision:q.head,check:currentStatus,session:verification.session,dirty,headMoved:!stable,items:outstanding,threads,history,resolutions,links,evidence,ancestor,plan,threadDeliveries};
}
async function showAttention(s:PatchServices,q:Scope,o:Options){
    const limit=reportOutcome(compileSessionQuery({last:o.last??'5'}),s.error).count!;
    const {threads,history,resolutions,evidence,ancestor,plan,threadDeliveries,...view}=await attention(s,q);
    const recovered=await recentRecoveries(history,evidence,view.links,q.head,ancestor,limit);
    const seenVerified=new Set<string>();
    const verified=new Set(plan?.verified.map(d=>d.session));
    const recent=history.filter(r=>{if((r.state!=='verified'&&!verified.has(r.session))||seenVerified.has(r.key)||view.items.some(i=>i.revision===r.revision&&i.state==='check failed'))return false;seenVerified.add(r.key);return true;}).slice(0,limit);
    const actions=attentionActions(view.items,view.links,history);
    const recoveredKeys=new Set(recovered.map(r=>r.patch.key));
    const visibleRecent=recent.filter(r=>!recoveredKeys.has(r.key));
    if(o.json){s.output(JSON.stringify({...view,recent,recovered,actions},null,2)+'\n');return;}
    s.output('HEAD '+view.revision.slice(0,12)+' — '+view.check.toUpperCase()+(view.dirty?' (working tree dirty)':view.headMoved?' (HEAD moved)':'')+'\n');
    if(!o.full){
        if(plan?.headVerification==='failed'&&view.session){
            for(const f of plan.failures.filter(f=>f.failure.stable&&f.observedSessions.includes(view.session!)).slice(0,3))
                s.output('Failed scope: '+describeFailure(f)+'\n');
            s.output('Failure report: laoban log --failure --session '+view.session+' --clip\n');
        }
        const groups=Object.entries(actions).filter(([stage])=>stage!=='ignored') as [Exclude<keyof typeof actions,'ignored'>,typeof actions.incoming][];
        if(!groups.some(([,rows])=>rows.length))s.output('No outstanding deliveries\n');
        for(const [stage,rows] of groups){
            if(!rows.length)continue;
            s.output('\n'+actionHeadings[stage]+'\n');
            s.output(historyTable([['PATCH FILE','#','TASK','COMMIT MESSAGE','STATUS','NEXT ACTION'],...rows.flatMap(i=>messageRows([
                compactPatchName(i.filename),String(i.number??'—')+(i.resolves.length?' (for '+i.resolves.map(n=>'#'+n).join(', ')+')':''),i.task,i.status,i.nextAction],3,history.find(p=>p.session===(i.deliverySession??i.session))?.message??i.message??i.subject,o.fullMessage))]));
        }
        if(actions.ignored.length)s.output('\n'+actions.ignored.length+' ignored (see patch status --full)\n');
        if(recovered.length)s.output('\nRecently recovered\n'+historyTable([['#','PATCH FILE','TASK','COMMIT MESSAGE','RESULT'],...recovered.flatMap(r=>messageRows([String(r.patch.number),compactPatchName(r.patch.filename),r.patch.manifest?.thread.title??'—',recoveryStatus(r)],3,r.patch.message??r.patch.subject,o.fullMessage))]));
        if(visibleRecent.length)s.output('\nRecently verified\n'+historyTable([(visibleRecent.some(r=>r.batch)?['#','PATCH FILE','TASK','COMMIT MESSAGE','VERIFICATION']:['#','PATCH FILE','TASK','COMMIT MESSAGE']),...visibleRecent.flatMap(r=>messageRows([
            String(r.number),compactPatchName(r.filename),r.manifest?.thread.title??'—',...(visibleRecent.some(r=>r.batch)?[r.batch?batchLabel(r.batch,r.session,new Map(history.map(p=>[p.session,p.number]))):'—']:[])],3,r.message??r.subject,o.fullMessage))]));
        return;
    }
    if(!view.items.length)s.output('No outstanding deliveries\n');
    const groups=[
        ['Ignored',view.items.filter(i=>i.resolution?.ignored)],
        ['Needs your attention',view.items.filter(i=>!i.resolution?.ignored&&(!i.resolution?.copied||!!i.responses?.length)&&i.state!=='ready'&&!['integrating','rebase handover','check queued','check running','check offered','check failed — handover'].includes(i.state))],
        ['Incoming',view.items.filter(i=>i.state==='ready')],
        ['In progress',view.items.filter(i=>['integrating','rebase handover','check queued','check running','check offered','check failed — handover'].includes(i.state))],
        ['Resolution requested (clipboard prepared)',view.items.filter(i=>!i.resolution?.ignored&&i.resolution?.copied&&!i.responses?.length)]
    ] as const;
    for(const [title,rows] of groups){
        if(!rows.length)continue;
        s.output('\n'+title+'\n');
        s.output(historyTable([['PATCH FILE','#','TASK','COMMIT MESSAGE','STATUS','NEXT ACTION'],...rows.flatMap(i=>messageRows([
            i.filename,String(i.number??'—'),itemTask(i),i.responses?.length?i.state+' — '+resolutionSummary(i.responses):i.state,i.resolution?.ignored?'—':nextAction(i)],3,history.find(p=>p.session===(i.deliverySession??i.session))?.message??i.message??i.subject,o.fullMessage))]));
        if(o.full)for(const i of rows){
            s.output('  '+i.filename+(i.revision?' @ '+i.revision:'')+(i.session?' ('+i.session+')':'')+'\n');
            if(i.reason)s.output('  Reason: '+i.reason+'\n');
            if(i.batch)s.output('  Shared check: '+batchLabel(i.batch,i.session??'')+' @ '+i.batch.revision+'\n');
            if(i.failureReport)s.output('  Failure report: '+i.failureReport+'\n');
            if(i.archive)s.output('  AI handover ZIP: '+i.archive+'\n');
        }
    }
    const verifiedTargets=new Set(view.links.filter(l=>l.state==='verified').map(l=>l.target.session));
    const links=o.full?view.links:view.links.filter(l=>l.state==='verified'?recent.some(r=>r.session===l.response.session):!verifiedTargets.has(l.target.session)&&
        (view.items.some(i=>i.session===l.target.session||i.session===l.response.session||i.filename===l.response.filename)||!l.response.session));
    if(links.length)s.output('\nResolution deliveries\n'+resolutionTable(links));
    if(recovered.length)s.output('\nRecently recovered\n'+historyTable([['#','PATCH FILE','COMMIT MESSAGE','RESULT','FAILED SESSION','VERIFIED SESSION','REVISION'],...recovered.flatMap(r=>messageRows([String(r.patch.number),r.patch.filename,recoveryStatus(r),r.failureSession,r.proof.session??'—',r.proof.revision],2,r.patch.message??r.patch.subject,o.fullMessage)) ]));
    if(visibleRecent.length)s.output('\nRecently verified\n'+historyTable([['#','TASK','PATCH FILE','COMMIT MESSAGE','COMMIT'],...visibleRecent.flatMap(r=>messageRows([
        String(r.number),r.manifest?.thread.title??'—',r.filename,r.revision?.slice(0,12)??'—'],3,r.message??r.subject,o.fullMessage))]));
}
const resolutionTable=(links:readonly ResolutionLink[])=>historyTable([['RESOLVES','RESPONSE','STATUS','TASK'],...links.map(l=>[
    '#'+l.target.number+' '+l.target.key,(l.response.number?'#'+l.response.number+' ':'')+l.response.filename,l.state,l.response.manifest.thread.title
])]);
async function showThreads(s:PatchServices,q:Scope,o:Options){
    const view=await attention(s,q);
    const existing=new Map(view.threads.map(t=>[t.id,{...t,state:t.state as string}]));
    for(const i of view.items)if(i.thread&&!existing.has(i.thread))existing.set(i.thread,{id:i.thread,title:i.title??i.thread,state:'incoming'});
    const rows=[...existing.values()].map(t=>{
        const items=view.items.filter(i=>i.thread===t.id&&!i.resolution?.ignored);
        return {...t,attention:items,summary:items.length?items.map(i=>i.state).filter((x,i,a)=>a.indexOf(x)===i).join(', '):
            t.state==='closed'?'closed':t.revision?'no outstanding deliveries':'no deliveries yet'};
    }).filter(t=>o.all||t.state!=='closed'||t.attention.length).sort((a,b)=>Number(!!b.attention.length)-Number(!!a.attention.length)||a.id.localeCompare(b.id));
    if(o.json){s.output(JSON.stringify(rows,null,2)+'\n');return;}
    if(!rows.length){s.output('No development threads\n');return;}
    s.output(historyTable([['THREAD','TITLE','STATE','LAST DELIVERY','REVISION','ATTENTION'],...rows.map(t=>[
        t.id,t.title,t.state,t.deliveryFile??'—',t.revision?.slice(0,12)??'—',t.summary])]));
    for(const t of rows)for(const i of t.attention){
        s.output('  '+t.id+': '+i.filename+(i.session?' ('+i.session+')':'')+(i.archive?' → '+i.archive:'')+'\n');
    }
}
async function showTaskStatus(s:PatchServices,q:Scope,pattern:string|undefined,o:Options){
    const view=await attention(s,q);
    const tasks=new Map(view.threads.map(t=>[t.id,t.title]));
    for(const row of view.history)if(row.manifest&&!tasks.has(row.manifest.thread.id))tasks.set(row.manifest.thread.id,row.manifest.thread.title);
    for(const row of view.items)if(row.thread&&!tasks.has(row.thread))tasks.set(row.thread,row.title??row.thread);
    const latest=view.history.find(r=>r.manifest&&r.session.endsWith('-patch-receive'));
    let selected:string[];
    if(pattern!==undefined){
        let regex:RegExp;try{regex=new RegExp(pattern,'i');}catch{throw Error('Invalid task regular expression: '+pattern);}
        selected=[...tasks].filter(([id,title])=>regex.test(id)||regex.test(title)).map(([id])=>id);
    }else selected=[...tasks.keys()].filter(id=>o.all||view.threads.find(t=>t.id===id)?.state!=='closed'||view.items.some(i=>i.thread===id&&!i.resolution?.ignored));
    if(pattern!==undefined&&!selected.length){s.output('No matching development tasks.\n');return;}
    // Retain most recent task first in the structured/detail history.
    if(latest?.manifest&&selected.includes(latest.manifest.thread.id))selected=[latest.manifest.thread.id,...selected.filter(id=>id!==latest.manifest!.thread.id)];

    const rows=selected.map(id=>{
        const keys=new Set(view.history.filter(r=>r.manifest?.thread.id===id).map(r=>r.key));
        const history=view.history.filter(r=>keys.has(r.key));
        return {id,title:tasks.get(id)??id,history,attention:view.items.filter(i=>i.thread===id),resolutions:view.resolutions.filter(r=>r.task===id),links:view.links.filter(l=>l.target.key.startsWith(id+'/')||l.response.manifest.thread.id===id||view.resolutions.some(r=>r.task===id&&r.targetSession===l.target.session))};
    });
    if(pattern===undefined&&!o.full){
        const recovered=await recentRecoveries(view.history,view.evidence,view.links,q.head,view.ancestor,view.history.length);
        const overview=taskOverview(rows.map(r=>({...r,thread:view.threads.find(t=>t.id===r.id),lastDelivery:view.threadDeliveries.get(r.id)})),attentionActions(view.items,view.links,view.history),view.plan,recovered);
        const head={project:view.project,revision:view.revision,check:view.check,session:view.session,dirty:view.dirty,headMoved:view.headMoved,
            lastReceipt:latest?.manifest?{number:latest.number,task:tasks.get(latest.manifest.thread.id)??latest.manifest.thread.title,change:latest.manifest.change.id}:undefined};
        if(o.json){s.output(JSON.stringify({head,overview,recovered:recovered.slice(0,5),tasks:rows},null,2)+'\n');return;}
        s.output(formatTaskOverview(head,overview,recovered,o.fullMessage));return;
    }
    if(o.json){s.output(JSON.stringify({tasks:rows},null,2)+'\n');return;}
    if(!rows.length){s.output('No active development tasks.\n');return;}
    for(const t of rows){
        s.output('\nTask: '+t.title+' ('+t.id+')\n');
        if(t.attention.length)s.output(historyTable([['#','PATCH FILE','COMMIT MESSAGE','STATUS','NEXT ACTION'],...t.attention.flatMap(i=>messageRows([
            String(i.number??'—'),i.filename,i.resolution?.ignored?'ignored — '+i.state:i.responses?.length?i.state+' — '+resolutionSummary(i.responses):i.resolution?.copied?'resolution requested — '+i.state:i.state,i.resolution?.ignored?'—':nextAction(i)],2,t.history.find(r=>r.session===i.session)?.message??i.subject,o.fullMessage))]));
        if(t.history.length)s.output('\nDelivery history\n'+historyTable([['#','ATTEMPT','PATCH FILE','COMMIT MESSAGE','RESULT','COMMIT','SESSION'],...t.history.flatMap(r=>messageRows([
            String(r.number),String(r.manifest?.change.attempt??'—'),r.filename,r.state+(r.batch?' ('+batchLabel(r.batch,r.session)+')':''),r.revision?.slice(0,12)??'—',r.session],3,r.message??r.subject,o.fullMessage))]));
        else s.output('No recorded deliveries.\n');
        if(t.resolutions.length)s.output('\nResolution history\n'+historyTable([['#','PATCH','RESULT','SESSION'],...t.resolutions.map(r=>[
            String(r.number),r.filename,r.ignored?'ignored':r.copied?'clipboard prepared':'requested — clipboard not confirmed',r.session])]));
        if(t.links.length)s.output('\nResolution deliveries\n'+resolutionTable(t.links));
    }
}
async function readEvidence(s:PatchServices,path:string|undefined):Promise<Uint8Array|undefined>{
    if(!path)return undefined;
    try{return await s.configFiles.inspect(path)==='file'?await s.configFiles.readBytes(path):undefined;}catch{return undefined;}
}
function selectFailure(view:Awaited<ReturnType<typeof attention>>,selector:string|undefined){
    const index=new Map(view.history.map((r,i)=>[r.session,i] as const));
    const outstanding=view.items.filter(i=>canResolve(i)&&!i.resolution?.ignored).sort((x,y)=>(index.get(x.deliverySession??x.session!)??Number.MAX_SAFE_INTEGER)-(index.get(y.deliverySession??y.session!)??Number.MAX_SAFE_INTEGER));
    let selected:AttentionItem|undefined;
    if(selector===undefined)selected=outstanding[0];
    else if(/^-[1-9]\d*$/.test(selector))selected=outstanding[Number(selector.slice(1))];
    else if(/^[1-9]\d*$/.test(selector)){
        const matches=outstanding.filter(i=>i.number===Number(selector));
        if(matches.length>1)throw Error('Several outstanding sessions share patch #'+selector+'; use a newer attempt or explicit session ID');
        selected=matches[0];
    }else{
        const matches=outstanding.filter(i=>i.session===selector);
        if(matches.length>1)throw Error('Several candidate deliveries share this check session; select a patch number');
        selected=matches[0];
    }
    if(!selected)throw Error('No matching outstanding failed delivery'+(selector?' for '+selector:'')+'; use patch status to see actions');
    return selected;
}
async function ignoreTasks(s:PatchServices,q:Scope,selector:string){
    const view=await attention(s,q);
    const values=selector.split(',').map(v=>v.trim());
    if(values.length>1&&values.some(v=>!/^[1-9]\d*$/.test(v)))throw Error('Supply comma-separated positive patch numbers');
    const selected=values.map(v=>selectFailure(view,v));
    const sessions=new Set<string>();
    for(const i of selected){
        const identity=JSON.stringify([i.session,i.key,i.number]);
        if(sessions.has(identity))throw Error('Duplicate patch #'+i.number);
        sessions.add(identity);
    }
    for(const i of selected){
        const result:ResolutionResult={targetSession:i.session!,key:i.key!,number:i.number!,task:i.thread,title:i.title,filename:i.filename,attempt:i.attempt,revision:i.revision,copied:false,ignored:true};
        await s.recordResolution(q.root,result,async()=>{});
        s.output('Ignored #'+i.number+' — '+i.filename+' (failure retained in history; verification unchanged).\n');
    }
}
async function resolveTask(s:PatchServices,c:ExecutionContext,q:Scope,selector:string|undefined){
    const view=await attention(s,q),a=s.patchAccess;
    if(selector){
        const matched=view.plan?.corrections.filter(c=>String(c.target.number)===selector||c.target.session===selector);
        if(matched?.length&&!view.items.some(i=>canResolve(i)&&(String(i.number)===selector||i.session===selector))){
            const correction=matched.find(c=>c.proof)??matched.at(-1)!;
            s.output('Patch #'+correction.target.number+' already has integrated correction #'+correction.response.number+
                (correction.proof?' — affected failure verified by '+correction.proof.session:' — awaiting verification of the affected scope')+
                '. No new resolution requested.\nUse patch status for current actions.\n');
            return;
        }
    }
    const selected=selectFailure(view,selector);
    const i=selected,number=i.number!,targetSession=i.session!,key=i.key!;
    const row=view.history.find(r=>r.session===(i.deliverySession??targetSession))??view.history.find(r=>r.key===key);
    const result:ResolutionResult={targetSession,key,number,task:i.thread,title:i.title,filename:i.filename,attempt:i.attempt,revision:i.revision,copied:false};
    s.output('Selected '+(selector===undefined?'most recent outstanding failure ':selector.startsWith('-')?'previous outstanding failure ':'')+'#'+number+' — '+itemTask(i)+'\n'+
        i.filename+' — '+i.state+' ('+targetSession+')\n');
    await s.recordResolution(q.root,result,async resolutionSession=>{
        s.output('Session: '+resolutionSession+'\n');
        const head=await a.head(q.root);
        const manifest=row?.manifest;
        const rebase=i.state==='rebase required';
        const reportPath=i.failureReport??(i.checkedRevision?s.configFiles.paths.join(q.root,'.laoban','sessions',targetSession,'laoban-failure-'+targetSession+'.md'):undefined);
        const report=await readEvidence(s,reportPath);
        if(report)result.failureReport=reportPath;
        const ref:ResolutionReference={number,session:targetSession,key};
        const refs=[...(manifest?.resolves??[]).filter(r=>r.session!==targetSession&&!view.plan?.corrections.some(c=>c.proof&&
            c.target.session===r.session&&c.target.key===r.key&&c.target.number===r.number)),ref];
        const resolutionYaml='resolves:\n'+refs.map(r=>'  - number: '+r.number+'\n    session: '+r.session+'\n    key: '+r.key+'\n').join('');
        const prompt='Laoban task: '+itemTask(i)+'\nProject: '+q.project+'\nPatch #'+number+': '+i.filename+'\n'+
            'Development thread: '+(i.thread??'unknown')+'\nChange: '+(i.change??manifest?.change.id??'unknown')+'\n'+
            'Original session: '+targetSession+'\nCurrent Git SHA: '+head+'\n'+
            (i.revision?'Integrated revision: '+i.revision+'\n':'')+(i.subject?'Commit: '+i.subject+'\n':'')+
            (i.checkedRevision?'Checked revision: '+i.checkedRevision+'\nVerification session: '+targetSession+'\n'+
                (i.failureScopes?.length?'Affected failure evidence: '+i.failureScopes.join('; ')+'\n':'')+
                (i.candidateNumbers?.length?'Candidate deliveries: '+i.candidateNumbers.map(n=>'#'+n).join(', ')+'\n':'')+
                'Examine your contribution to the failure. Correct defects attributable to your change, but do not modify unrelated functionality to compensate for another delivery.\n':'')+
            (rebase?'Rebase the original delivery against the attached current source. Keep the project, thread and change IDs and supersedes list; increment attempt to '+((i.attempt??manifest?.change.attempt??1)+1)+'.\n':
                i.state==='check inconclusive'?'Verification is inconclusive, not proof of a software defect. Investigate the evidence and establish a definitive check before proposing a code fix. The original commit is retained.\n':
                'Investigate the reported verification failure. This does not establish that this patch caused the failure. The original commit is retained; fix forward with a new change ID in the same development thread.\n')+
            'Return a Laoban delivery ZIP following the project AI_DELIVERY.md instructions.\n'+
            'Include the following in change.yaml to link this response to the exact failed delivery. Preserve inherited references on rebase; for a fix forward retain earlier references only if still addressed. Do not change reference values.\n'+resolutionYaml;
        let extra='';
        let optionalArchive:string|undefined;
        if(!rebase&&report){
            for(const path of [i.resolution?.archive,i.archive])if(path){
                try{if(await s.configFiles.inspect(path)==='file'){optionalArchive=path;break;}}catch{/* Recreate if the earlier file has gone. */}
            }
        }
        if(rebase||!report||!optionalArchive){
            // Preserve original delivery material, including when the download
            // has been removed. Never construct a missing patch from a subject.
            let members:Member[]=[],reusable:string|undefined;
            if(rebase){
                for(const path of [i.resolution?.archive,i.archive]){
                    if(!path)continue;
                    try{
                        const old=s.decodeDelivery(await a.read(path));
                        const snapshot=old.find(m=>m.path==='.laoban/review.json');
                        const meta:unknown=snapshot?JSON.parse(decodeUtf8(snapshot.bytes)):undefined;
                        const source=old.filter(m=>['.laoban/handover/change.yaml','.laoban/handover/change.patch','.laoban/handover/commit.txt'].includes(m.path));
                        if(source.length!==3)continue;
                        const originalManifest=parseManifest(JSON.parse(decodeUtf8(source.find(m=>m.path.endsWith('/change.yaml'))!.bytes)));
                        if(!manifest||!sameLogicalChange(originalManifest,manifest)||originalManifest.change.attempt!==manifest.change.attempt)continue;
                        members=source;
                        if(isDocumentObject(meta)&&meta.commitSha===head&&meta.dirty===false&&!await a.status(q.root)&&old.some(m=>m.path==='.laoban/handover/FOR_AI.md'&&decodeUtf8(m.bytes).includes(resolutionYaml))){reusable=path;break;}
                    }catch{/* Unavailable, stale or oversized earlier archive: rebuild using the download if possible. */}
                }
                const found=members.length?[]:await discover(s,q,{});
                const original=found.find(e=>e.pkg&&manifest&&sameLogicalChange(e.pkg.manifest,manifest)&&e.pkg.manifest.change.attempt===manifest.change.attempt)?.pkg;
                if(original)members=[handoverMember('change.yaml',JSON.stringify(original.manifest,null,2)+'\n'),handoverMember('commit.txt',original.message),{path:'.laoban/handover/change.patch',bytes:original.patch}];
                if(!members.length)extra='Original patch unavailable in this workspace; use the original delivery from the AI conversation.\n';
            }
            const taskMember=i.thread?[handoverMember('task.json',JSON.stringify({version:1,project:q.project,thread:{id:i.thread,title:itemTask(i)}},null,2)+'\n')]:[];
            const current=reusable??await s.rebaseArchive(c,q.root,{sessionId:targetSession,members:[handoverMember('FOR_AI.md',prompt+extra),...taskMember,...members]});
            result.archive=current;
            s.output((rebase||!report?'Upload current source ZIP: ':'Current source ZIP (if needed): ')+current+'\n');
        }else{
            // Report is the compact handover. An earlier source snapshot is
            // optional, not represented as the current revision.
            result.archive=optionalArchive;s.output('Earlier source ZIP (if needed): '+optionalArchive+'\n');
        }
        if(report)s.output('Failure report: '+reportPath+'\n');
        const details=report?new TextDecoder().decode(report):'';
        const limit=24000;
        const clipboard=prompt+extra+(result.archive?'Review ZIP: '+result.archive+'\n':'')+
            (details?'\nFailure report:\n'+details.slice(0,limit)+(details.length>limit?'\n[Trimmed; upload full report: '+reportPath+']\n':''):'');
        if(await a.head(q.root)!==head)throw Error('HEAD changed while preparing the handover; run task resolve again for current source.');
        if(!s.copyToClipboard)throw Error('Clipboard unavailable; prepared files and instructions are listed above.\n'+clipboard);
        try{await s.copyToClipboard(clipboard);}
        catch(error){throw Error('Clipboard failed: '+reason(error)+'\nCopy these instructions manually:\n'+clipboard);}
        result.copied=true;
        s.output('AI instructions copied to clipboard. Paste into the '+itemTask(i)+' conversation'+(rebase||!report?' after uploading the source ZIP':'')+'.\n');
    });
}
export function registerPatchCommands<C>(cli:CliTypeclass<C>,root:C,s:PatchServices){
    const task=cli.command(root,'task');cli.description(task,'Start, inspect and resolve AI-assisted development tasks');
    registerCommand(cli,task,{name:'start',description:'Create a development thread and an AI starter review ZIP',
        arguments:[{syntax:'<title>',description:'Human-readable task title'}],
        options:[{flags:'--id <id>',description:'Explicit development thread ID (default: derived from title)'},{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([title]:[string],o:Options&{id?:string})=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async context=>{
            const thread=o.id??taskId(title);
            if(!nonblank(title)||!id(thread))throw Error('Invalid task title or ID; use --id with a valid development thread ID');
            const q=await scope(s,o),a=s.patchAccess;
            if((await threadViews(a,q.root)).some(t=>t.id===thread))throw Error('Thread already exists: '+thread+'; choose a distinct --id');
            const init=await loadTaskInit(s.configFiles,q.root,s.formats);
            const {prompt,handover}=await taskHandover(s.configFiles,q.root,init,{project:q.project,id:thread,title});
            // A failed context acquisition or ZIP must not create a thread.
            // Archive outside the transaction lock; only registry mutation is serialised.
            const archive=await s.rebaseArchive(context,q.root,handover);
            await a.lock(q.root,()=>changeThread(a,q.root,s.output,thread,'start',title));
            s.output('Task: '+title+' ('+thread+')\nStarter ZIP: '+archive+'\n\n'+prompt);
        })});
    registerCommand(cli,task,{name:'status',description:'Overview of active tasks; supply a pattern for detailed task history',
        arguments:[{syntax:'[pattern]',description:'Case-insensitive task title or ID regular expression'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'},{flags:'--json',description:'Structured task status and history'},{flags:'--full',description:'Show detailed histories for active tasks'},{flags:'--full-message',description:'Show complete commit messages'},{flags:'--all',description:'Include closed tasks'}],
        action:async([pattern]:[string|undefined],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>showTaskStatus(s,await scope(s,o),pattern,o))});
    registerCommand(cli,task,{name:'resolve',description:'Prepare AI handover and copy instructions; defaults to the latest failure',
        arguments:[{syntax:'[number]',description:'Patch number, session ID, or relative selector -1, -2'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([selector]:[string|undefined],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async c=>{
            if(cli.options<GlobalOptions&{clip?:boolean}>(root).clip)throw Error('task resolve already prepares its own clipboard content; omit --clip');
            await resolveTask(s,c,await scope(s,o),selector);
        })});
    registerCommand(cli,task,{name:'ignore',description:'Accept outstanding failures without resolving them',
        arguments:[{syntax:'<numbers...>',description:'Patch number, comma-separated patch numbers, or exact failure session ID'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([selectors]:[string[]],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            if(!selectors?.length)throw Error('Supply a patch number or failure session ID');
            await ignoreTasks(s,await scope(s,o),selectors.join(','));
        })});
    const parent=cli.command(root,'patch');cli.description(parent,'Receive AI deliveries, see outstanding work and manage development threads');
    cli.helpAfter(parent,'\nEveryday: patch receive, patch status, patch threads.\nAdvanced recovery and compatibility commands are documented in the patch README.\nUse patch status --all for delivery history.');
    registerPlannerDiagnostic(cli,root,parent,s);
    const threadCommand=registerCommand(cli,parent,{name:'thread',description:'Inspect changes to integration history since the thread last delivered',
        arguments:[{syntax:'<id>',description:'Development thread ID'}],options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([thread]:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            if(!id(thread))throw Error('Invalid development thread ID');
            const q=await scope(s,o),view=await attention(s,q);
            const t=view.threads.find(t=>t.id===thread),outstanding=view.items.filter(i=>i.thread===thread&&!i.resolution?.ignored);
            if(!t&&!outstanding.length)throw Error('Unknown development thread: '+thread);
            s.output('Thread: '+thread+' — '+(t?.title??outstanding[0]?.title??thread)+'\nState: '+(t?.state??'incoming')+'\n');
            for(const i of outstanding)s.output('  '+i.filename+' — '+i.state+(i.session?' ('+i.session+')':'')+(i.archive?' → '+i.archive:'')+'\n');
            if(!t?.revision){s.output('No integrated deliveries yet\n');return;}
            const d=await s.patchAccess.threadDelta(q.root,thread);
            s.output('Last delivery: '+d.revision+'\nHEAD: '+d.head+'\n'+(d.commits||'No intervening commits\n')+d.files);
        })});
    for(const action of ['start','close','reopen'] as const){
        registerCommand(cli,threadCommand,{name:action,description:action+' a development thread',arguments:[{syntax:'<id>',description:'Development thread ID'}],
            options:[{flags:'--directory <path>',description:'Directory within the target Git project'},...(action==='start'?[{flags:'--title <title>',description:'Human-readable thread title'}]:[])],
            action:async([thread]:[string],o:Options&{title?:string})=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
                const q=await scope(s,o);await s.patchAccess.lock(q.root,()=>changeThread(s.patchAccess,q.root,s.output,thread,action,o.title));
            })});
    }
    for(const name of ['status','inbox','receive','verify','commit','discard','threads'] as const){
        registerCommand(cli,parent,{name,hidden:['inbox','verify','commit','discard'].includes(name),description:{status:'Show outstanding deliveries and project verification',inbox:'Inspect incoming and pending deliveries',receive:'Integrate incoming deliveries in arrival order and verify their commits',verify:'Recheck the last delivered revision at HEAD',commit:'Recover an interrupted delivery',discard:'Discard the unmodified pending delivery',threads:'List development threads and outstanding work'}[name],
            options:[{flags:'--directory <path>',description:'Directory within the target Git project'},
                ...(['inbox','receive'].includes(name)?[{flags:'--file <path>',description:'Explicit delivery ZIP'}]:[]),...(name==='receive'?[{flags:'--defer-check',description:'Integrate deliveries without starting verification; check later'}]:[]),...(['inbox','receive','status'].includes(name)?[{flags:'--full',description:'Show manifest, revision and applicability details'}]:[]),
                ...(['status','inbox','threads'].includes(name)?[{flags:'--json',description:'Emit structured states'}]:[]),...(name==='inbox'?[{flags:'--all',description:'Include integrated, superseded and other-project deliveries in the scan window'}]:[]),...(name==='threads'?[{flags:'--all',description:'Include closed threads without outstanding work'}]:[]),...(name==='status'?[{flags:'--full-message',description:'Show complete commit messages'},{flags:'--all',description:'Show all recorded delivery sessions'},{flags:'--last <count>',description:'Recent outcomes per section (default: 5); with --all/--failed, limit raw sessions'},{flags:'--failed',description:'Show only failed delivery sessions'}]:[])],
            action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async c=>{
                const q=await scope(s,o);
                if(name==='status'){if(o.all||o.failed)s.output(await s.deliveryHistory(q.root,o,q.project));else await showAttention(s,q,o);}
                else if(name==='inbox'){
                    const candidates=relevant(await scan(s,q,o),o);
                    const rebases=candidates.some(r=>r.manifest&&['new','conflict'].includes(r.state))?rebaseEvidence(await s.readDeliverySessions(q.root,q.project),parseManifest):[];
                    const rows=annotateRequestedRebases(candidates,rebases),r=parseReceipt(await s.patchAccess.readReceipt(q.root));
                    const checks=(await threadViews(s.patchAccess,q.root)).filter(t=>t.check?.revision===q.head).map(t=>({thread:t.id,...t.check!}));
                    if(o.json)s.output(JSON.stringify({project:q.project,revision:q.head,pending:r?{manifest:r.manifest,path:r.path,phase:r.phase}:null,checks,deliveries:rows.map(({pkg,merged,...row})=>({...row,...(merged?{integration:'three-way'}:{})}))},null,2)+'\n');
                    else {show(s,rows,o);if(r)s.output('Pending: '+r.manifest.thread.id+'/'+r.manifest.change.id+' ('+r.phase+')\n');for(const check of checks)s.output('HEAD check: '+check.state.toUpperCase()+' ('+check.thread+')\n');}
                }else if(name==='threads'){await showThreads(s,q,o);}
                else {
                    // File enumeration and ZIP decoding are not Git transactions.
                    if(name==='receive')await migratePatchIds(s,q);
                    const found=name==='receive'?await discover(s,q,o):[];
                    if(name==='receive'&&!o.file){await receiveBatch(s,c,q,o,found);return;}
                    const result:DeliveryResult={};
                    const transaction=(session?:DeliverySession)=>s.patchAccess.lock(q.root,async()=>{
                        const current={...q,head:await s.patchAccess.head(q.root)};
                        return name==='receive'?receive(s,c,current,o,found,result,session):pending(s,c,current,name,result,session);
                    });
                    if(name==='discard'){await transaction();return;}
                    await s.recordDelivery(q.root,name,result,async session=>{
                        const job=await transaction(session);
                        await captureIntegrationImpact(s.impactService,q.root,result,session);
                        if(name==='receive'&&o.deferCheck&&job?.kind==='verify')await deferVerification(s,result,session);
                        else await afterTransaction(s,c,q,job,result,session,o.full);
                    });
                }
            })});
    }
}

export {patchSessions} from './patch-sessions';
export {planResolution} from './planner/resolution-planner';
import {registerPlannerDiagnostic} from './planner/diagnostic';
import type {RevisionHistory} from './planner/history';
