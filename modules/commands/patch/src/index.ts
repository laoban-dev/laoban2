import {isIgnored} from './attention-receipts';
import {attention} from './attention-view';
export type {AttentionView} from './attention-view';
import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,reportOutcome} from '@laoban/command-support';
import type {GlobalOptions,ClipboardWriter} from '@laoban/command-support';
import {isDocumentObject} from '@laoban/config-discovery';
import type {ExecutionContext,Output} from '@laoban/observability';
import type {ScriptInvocationEvidence} from '@laoban/command-script';
import type {SessionHistoryRecord,SessionHistoryReadOptions} from '@laoban/session';
import {compileSessionQuery} from '@laoban/command-history';
import {presentAttention,presentThreads,presentTaskStatus} from './status-presentation';
import {rebaseEvidence} from './attention';
import {taskId} from './task-init';
import type {TaskIdentity} from './task-init';
import {prepareTaskHandover,presentTaskHandover,restartThread,restartContext,duplicateTaskMessage} from './task-handover';
import type {PreparedTaskHandover,TaskHandoverAction} from './task-handover';
import {parsePatchIds,legacyNumbers,nextPatchId} from './patch-ids';
import {reservePatchId} from './patch-id-allocation';
import {taskPatches,resolutionActivities} from './task-activity';
import type {ResolutionResult,ResolutionActivity,ResolutionLink,TaskPatch} from './task-activity';
import type {InvestigationAssessment} from './planner/investigation-rules';
import type {CorrectionAssessment} from './planner/corrections';
import {noChangeResult} from './planner/resolution-handover';

import {parseManifest,logicalKey} from './delivery/manifest';
import type {ChangeManifest} from './delivery/manifest';
import {id,nonblank,positive} from './delivery/validation';
import {commitMessage,containsChange,containsSupersession,subject,deliveryCommitDetails} from './delivery/commit-trailers';
import {handoverMember} from './delivery/package';
import {resolveTask,ignoreTasks} from './task-resolution';
import type {Handover} from './delivery/package';
import {parseReceipt} from './delivery/receipt';
import type {Receipt} from './delivery/receipt';

import {scope} from './project-scope';
import type {Scope,ScopeAccess,ScopeServices} from './project-scope';
import {threadViews,saveThread} from './threads/registry';
import {acquireAttentionEvidence} from './attention-evidence';
import type {ThreadWriter,ThreadRecord} from './threads/registry';
import {changeThread} from './threads/lifecycle';
import {readTaskList,formatTaskList} from './threads/task-list';
import {discover} from './inbox/discovery';
import type {Discovered} from './inbox/discovery';
import {scan} from './inbox/applicability';
import type {InboxAccess,InboxServices} from './inbox/applicability';
import {relevant,decideReceive,selectDelivery} from './inbox/decisions';
import {show} from './inbox/presentation';
import {annotateRequestedRebases} from './inbox/recorded-rebases';
import {reason} from './diagnostics';
import {deliveryProgressLabel,deliveryIntakeLine} from './delivery/progress';
import {verifyCommitted,deliveryFooter} from './delivery/verify-committed';
import {runDeliveryBatch,deferVerification} from './delivery/batch-intake';
import type {VerificationJob,AfterTransaction} from './delivery/batch-intake';
import {registerImpactDiagnostic} from './evidence/impact-diagnostic';
import {captureIntegrationImpact} from './evidence/integration';
import type {PlannerEvidence} from './evidence/contract';
import type {ImpactService,ImpactComparison} from '@laoban/module-discovery';
import type {VerificationBatch} from './delivery/verification-batch';
import type {OnboardAccess} from './onboard-access';

export {parseManifest} from './delivery/manifest';
export type {ChangeManifest} from './delivery/manifest';
export {commitMessage,containsChange,containsSupersession} from './delivery/commit-trailers';
export {parsePackage} from './delivery/package';
export type {Handover} from './delivery/package';

export type {ThreeWayPatch} from './inbox/candidate';
export interface PatchAccess extends ScopeAccess,InboxAccess,ThreadWriter {
    fileName(path:string):string;
    tree(root:string):Promise<string>;idle(root:string,gitDirectory?:string):Promise<void>;
    apply(root:string,patch:Uint8Array):Promise<void>;
    readPatchIds(root:string,gitDirectory?:string):Promise<unknown>;writePatchIds(root:string,registry:unknown,gitDirectory?:string):Promise<void>;
    writeReceipt(root:string,receipt:Receipt,gitDirectory?:string):Promise<void>;clearReceipt(root:string,gitDirectory?:string):Promise<void>;
    lock<T>(root:string,work:()=>Promise<T>,gitDirectory?:string):Promise<T>;
    isAncestor(root:string,ancestor:string,descendant:string):Promise<boolean>;
    revisionHistory?(root:string,sha:string):Promise<RevisionHistory>;
    commitInfo(root:string,sha:string):Promise<{tree:string;parents:readonly string[];message:string}>;
    threadDelta(root:string,thread:string):Promise<{revision:string;head:string;commits:string;files:string}>;
    commitTree(root:string,sha:string):Promise<string>;discard(root:string):Promise<void>;commit(root:string,message:string):Promise<string>;tag(root:string,thread:string,sha:string):Promise<void>;
}
export type DeliveryPhase='integrating'|'rebase handover'|'check queued'|'check running'|'check offered'|'check failed — handover'|'check deferred';
export interface DeliveryResult {
    ignoredPresent?:true;
    phase?:DeliveryPhase;worker?:string;patchNumber?:number;patchKey?:string;batch?:VerificationBatch;
    parentRevision?:string;impact?:ImpactComparison;verificationScope?:'whole-project';
    filename?:string;revision?:string;patchCheck?:boolean;check?:boolean;checkCompletedAt?:string;headMoved?:boolean;workerRevision?:string;workerDispatch?:boolean;
    manifest?:ChangeManifest;archive?:string;subject?:string;message?:string;failureReport?:string;integration?:'direct'|'three-way';
}
export type DeliveryAction='receive'|'verify'|'commit'|'ignore';
export interface DeliverySession {readonly id:string;readonly rootCommand:string;update?():Promise<void>}
export interface DeliveryHistoryRecord extends SessionHistoryRecord {readonly liveDelivery?:Record<string,unknown>;readonly active?:boolean}
export interface PatchServices extends ScopeServices,InboxServices {
    readonly patchAccess:PatchAccess;readonly output:Output;
    readonly onboard?:OnboardAccess;
    readonly impactService?:ImpactService;
    readonly verifyPatch:(context:ExecutionContext,root:string,onSession:(id:string)=>void,parentSession:DeliverySession,failureContext?:ScriptInvocationEvidence,forceWorker?:boolean)=>Promise<void>;
    readonly recordDelivery:(root:string,action:DeliveryAction,result:DeliveryResult,work:(session:DeliverySession)=>Promise<void>)=>Promise<void>;
    readonly copyToClipboard?:ClipboardWriter;
    readonly recordTaskHandover:(root:string,task:TaskIdentity,action:TaskHandoverAction,clock:()=>Date,work:()=>Promise<PreparedTaskHandover>)=>Promise<PreparedTaskHandover>;
    readonly recordResolution:(root:string,result:ResolutionResult,work:(session:string)=>Promise<void>)=>Promise<void>;
    readonly readDeliverySessions:(root:string,project?:string,gitDirectory?:string,options?:SessionHistoryReadOptions)=>Promise<readonly DeliveryHistoryRecord[]>;
    readonly persistLegacyPatchNumbers:(root:string,history:readonly TaskPatch[])=>Promise<void>;
    readonly readPlannerEvidence?:(root:string,project:string,records?:readonly DeliveryHistoryRecord[],gitDirectory?:string,assessments?:import('./delivery/assessment').DeliveryAssessments)=>Promise<PlannerEvidence>;
    readonly deliveryHistory:(root:string,options:{all?:boolean;last?:string;failed?:boolean;json?:boolean},project:string,gitDirectory?:string)=>Promise<string>;
    readonly rebaseArchive:(context:ExecutionContext,root:string,handover?:Handover)=>Promise<string>;
}
type Options={directory?:string;file?:string;json?:boolean;all?:boolean;full?:boolean;fullMessage?:boolean;deferCheck?:boolean;last?:string;failed?:boolean};
const changedOnlyInIndex=(status:string)=>status.split('\0').filter(Boolean).every(e=>/^[AMDRCT]  /.test(e));
async function assertPending(s:PatchServices,q:Scope,r:Receipt){
    const a=s.patchAccess;await a.idle(q.root,q.gitDirectory);
    if(r.manifest.project!==q.project||r.head!==await a.head(q.root)||r.tree!==await a.tree(q.root)||
        !changedOnlyInIndex(await a.status(q.root)))throw Error('Pending delivery no longer matches HEAD, staged tree, or working tree; commit refused');
}
// Legacy receipts predate the stored filename. Recover it only from a
// uniquely matching delivery (including the commit's change/attempt trailers).
async function verificationFilename(s:PatchServices,q:Scope,commit:string,filename?:string){
    if(filename)return filename;
    const recorded=deliveryCommitDetails(commit)?.filename;
    if(recorded)return recorded;
    try{
        const matches=(await discover(s,q,{})).filter(d=>d.pkg&&d.pkg.manifest.project===q.project&&commitMessage(d.pkg).trim()===commit.trim());
        if(matches.length===1)return s.patchAccess.fileName(matches[0]!.path);
    }catch{/* An unavailable inbox cannot prevent an ordinary check. */}
    return 'Unknown (original delivery not available)';
}
async function checkCommitted(s:PatchServices,c:ExecutionContext,q:Scope,job:VerificationJob,result:DeliveryResult,session:DeliverySession,beforeHandover?:()=>Promise<void>,compactReceive=false){
    const a=s.patchAccess,{revision}=job;
    const message=job.message??(await a.commitInfo(q.root,revision)).message;
    const filename=await verificationFilename(s,q,message,job.filename);
    return verifyCommitted(s,c,q,{revision,filename,message,...(job.task?{task:job.task}:{})},result,session,beforeHandover,compactReceive);
}
async function afterTransaction(s:PatchServices,c:ExecutionContext,q:Scope,job:AfterTransaction,result:DeliveryResult,session:DeliverySession,full=false,beforeHandover?:()=>Promise<void>,compactReceive=false){
    if(!job||job.kind==='attention')return;
    if(job.kind==='verify')return checkCommitted(s,c,q,job,result,session,beforeHandover,compactReceive&&!full);
    result.phase='rebase handover';await session.update?.();
    const {pkg:p,revision,problem,conflicts}=job;
    // Package the live tree after releasing the transaction lock.
    const handover:Handover={members:[
        handoverMember('FOR_AI.md','Patch does not apply. Rebase against the source in this review archive. Keep project, thread and change IDs and the supersedes and resolves lists; increment attempt.\nPatch: '+s.patchAccess.fileName(p.path)+'\nSession: '+session.id+'\nRevision at applicability failure: '+revision+(conflicts?.length?'\nUnresolved files:\n'+conflicts.join('\n'):'')+'\nApplicability and merge errors:\n'+problem+'\n'),
        handoverMember('change.yaml',JSON.stringify(p.manifest,null,2)+'\n'),handoverMember('commit.txt',p.message),
        {path:'.laoban/handover/change.patch',bytes:p.patch}
    ]};
    const path=await s.rebaseArchive(c,q.root,handover);
    result.archive=path;await session.update?.();
    s.output('REBASE REQUIRED — '+deliveryProgressLabel(result)+'; patch does not apply.\nReview archive: '+path+'\n'+
        'Request rebase: '+p.manifest.thread.id+'/'+p.manifest.change.id+'; increment attempt to '+(p.manifest.change.attempt+1)+'.\n');
    if(conflicts?.length)s.output('Unresolved files: '+conflicts.join(', ')+'\n');
    else s.output('Automatic merge unavailable; see review archive for Git diagnostics.\n');
    if(full)s.output('Current Git SHA: '+revision+'\nPrevious base: '+(p.manifest.baseRevision??p.manifest.baseSnapshot)+'\nApplicability errors:\n'+problem+'\n');
    deliveryFooter(s,s.patchAccess.fileName(p.path),p.message);
    throw Error('Patch does not apply; working tree unchanged');
}
/** A fresh receive can migrate even with no eligible ZIP. Status stays read-only. */
async function migratePatchIds(s:PatchServices,q:Scope){
    const a=s.patchAccess;
    if(!legacyNumbers(parsePatchIds(await a.readPatchIds(q.root,q.gitDirectory))))return;
    await a.lock(q.root,async()=>{
        const saved=parsePatchIds(await a.readPatchIds(q.root,q.gitDirectory));
        if(!legacyNumbers(saved))return;
        const records=await s.readDeliverySessions(q.root,q.project,q.gitDirectory);
        const history=taskPatches(records,parseManifest,q.project);
        const next=nextPatchId(saved,history,records.length);
        if(!positive(next))throw Error('Patch identity registry exhausted');
        await s.persistLegacyPatchNumbers(q.root,history);
        await a.writePatchIds(q.root,{version:1,next},q.gitDirectory);
    },q.gitDirectory);
}
async function integrate(s:PatchServices,c:ExecutionContext,q:Scope,r:Receipt,result:DeliveryResult,full=false,session?:DeliverySession){
    const a=s.patchAccess;
    const recovering=result.patchNumber===undefined;
    if(r.patchNumber!==undefined)result.patchNumber=r.patchNumber;
    else if(recovering)await reservePatchId(s,q,logicalKey(r.manifest),result,session);
    result.filename=a.fileName(r.path);result.manifest=r.manifest;result.subject=subject(r.message);result.message=r.message;
    if(recovering){await session?.update?.();s.output(deliveryIntakeLine('Recovering',result,full));}
    const thread=(await threadViews(a,q.root,q.gitDirectory)).find(t=>t.id===r.manifest.thread.id);
    if(thread?.state==='closed')throw Error('Thread is closed; reopen it before recovering the delivery');
    const message=commitMessage(r,r.patchNumber===undefined?undefined:{patchNumber:r.patchNumber,filename:a.fileName(r.path)});
    let committed=await a.head(q.root);
    if(committed===r.head){
        await assertPending(s,q,r);
        const messages=(await a.history(q.root,r.manifest.change.id,r.manifest.thread.id)).map(entry=>entry.message);
        if(containsChange(messages,r.manifest))throw Error('Delivery already integrated');
        if(containsSupersession(messages,r.manifest))throw Error('Delivery superseded by an integrated delivery');
        committed=await a.commit(q.root,message);
    }else await a.idle(q.root,q.gitDirectory);
    const info=await a.commitInfo(q.root,committed);
    if(info.parents.length!==1||info.parents[0]!==r.head||info.message.trim()!==message.trim())throw Error('HEAD is not the exact pending delivery commit; inspect before advancing thread');
    if(info.tree!==r.tree||await a.tree(q.root)!==r.tree||await a.status(q.root))throw Error('Commit completed at '+committed+' but workspace/index changed; inspect before advancing thread');
    result.revision=committed;result.parentRevision=r.head;
    await a.tag(q.root,r.manifest.thread.id,committed);
    const record:ThreadRecord={id:r.manifest.thread.id,title:thread?.title===thread?.id?r.manifest.thread.title:thread?.title??r.manifest.thread.title,state:'active',deliveryFile:a.fileName(r.path)};
    await saveThread(a,q.root,record,q.gitDirectory);
    await a.clearReceipt(q.root,q.gitDirectory);
    result.patchCheck=true;
    if(full)s.output('Committed '+committed+'\nThread: laoban/thread/'+r.manifest.thread.id+'\n');
    return {kind:'verify',revision:committed,filename:a.fileName(r.path)} as const;
}
async function receive(s:PatchServices,c:ExecutionContext,q:Scope,o:Options,found:readonly Discovered[],result:DeliveryResult,session?:DeliverySession):Promise<AfterTransaction>{
    const a=s.patchAccess;
    await a.idle(q.root,q.gitDirectory);
    const interrupted=parseReceipt(await a.readReceipt(q.root,q.gitDirectory));
    if(interrupted){if(o.file)throw Error('Interrupted delivery pending; run patch receive without --file to recover');s.output('Recovering interrupted delivery\n');return integrate(s,c,q,interrupted,result,o.full,session);}
    if(await a.status(q.root))throw Error('Working tree or index is not clean; no delivery applied');
    const decision=decideReceive(await scan(s,q,o,found),o);
    if(decision.notices.length)show(s,decision.notices,o);
    if(decision.kind==='failure'){s.output('Next: laoban task resolve\n');throw Error('No eligible delivery');}
    if(decision.kind==='attention'){if(o.file)s.output('Next: laoban task resolve\n');return {kind:'attention'};}
    if(decision.kind==='skip'){
        if(o.file)s.output('No new deliveries.\n');
        return;
    }
    const row=selectDelivery(decision.eligible,o.file)!,p=row.pkg!;
    await reservePatchId(s,q,logicalKey(p.manifest),result,session);
    result.filename=a.fileName(p.path);result.patchCheck=row.state==='new';result.manifest=p.manifest;result.subject=subject(p.message);result.message=p.message;result.phase='integrating';
    await session?.update?.();
    s.output(deliveryIntakeLine('Receiving',result,o.full));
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
    const r:Receipt={version:1,patchNumber:result.patchNumber!,manifest:p.manifest,path:p.path,message:p.message,head:q.head,tree,phase:'applied'};
    await a.writeReceipt(q.root,r,q.gitDirectory);
    if(o.full)s.output('Applied '+p.manifest.thread.id+'/'+p.manifest.change.id+'\n');
    return integrate(s,c,q,r,result,o.full,session);
}
async function receiveBatch(s:PatchServices,c:ExecutionContext,q:Scope,o:Options,found:readonly Discovered[]){
    return runDeliveryBatch(s,q,o,found,{
        receive:(current,entries,result,session)=>receive(s,c,current,o,entries,result,session),
        finish:(job,result,session,beforeHandover)=>afterTransaction(s,c,q,job,result,session,o.full,beforeHandover,true),
        verify:(job,result,session)=>checkCommitted(s,c,q,job,result,session,undefined,!o.full),
    },c);
}
async function pending(s:PatchServices,c:ExecutionContext,q:Scope,action:'verify'|'commit'|'discard',result:DeliveryResult,session?:DeliverySession):Promise<AfterTransaction>{
    const a=s.patchAccess,r=parseReceipt(await a.readReceipt(q.root,q.gitDirectory));
    if(action==='verify'){
        if(r)throw Error('Interrupted delivery pending; recover with patch receive before checking');
        const matches=(await threadViews(a,q.root,q.gitDirectory)).filter(t=>t.revision===q.head);
        if(matches.length!==1)throw Error('HEAD is not a uniquely identified delivery revision; run laoban check');
        const info=await a.commitInfo(q.root,q.head),details=deliveryCommitDetails(info.message);
        if(details){
            if(details.patchNumber!==undefined)result.patchNumber=details.patchNumber;
            else await reservePatchId(s,q,details.key,result,session);
            result.patchKey=details.key;result.filename=details.filename??matches[0]!.deliveryFile??'Unknown (original delivery not available)';
            result.revision=q.head;result.subject=subject(info.message);result.message=details.message;
            await session?.update?.();
        }
        const filename=details?.filename??matches[0]!.deliveryFile;
        return {kind:'verify',revision:q.head,message:info.message,task:{title:matches[0]!.title,...(details?{attempt:details.attempt}:{})},...(filename?{filename}:{})};
    }
    if(!r)throw Error('No pending delivery');
    if(action==='commit')return integrate(s,c,q,r,result,true,session);
    await assertPending(s,q,r);
    await a.discard(q.root);
    await a.clearReceipt(q.root,q.gitDirectory);
    s.output('Discarded only the pending delivery; HEAD unchanged\n');
}
export interface AttentionItem {
    blocker?:import('./inbox/candidate').DeliveryBlocker|undefined;matchedRevision?:string|undefined;
    manifest?:ChangeManifest|undefined;ignoredPresent?:true;
    thread?:string|undefined;title?:string|undefined;change?:string|undefined;attempt?:number|undefined;filename:string;state:string;
    revision?:string|undefined;session?:string|undefined;archive?:string|undefined;failureReport?:string|undefined;subject?:string|undefined;message?:string|undefined;reason?:string|undefined;
    deliverySession?:string|undefined;checkedRevision?:string|undefined;candidateNumbers?:number[]|undefined;failureScopes?:readonly string[]|undefined;failureIds?:readonly string[]|undefined;
    number?:number|undefined;key?:string|undefined;batch?:VerificationBatch|undefined;investigationResult?:InvestigationAssessment<ResolutionActivity>|undefined;responses?:ResolutionLink[]|undefined;inspectSession?:string|undefined;correction?:CorrectionAssessment|undefined;
}
async function showAttention(s:PatchServices,q:Scope,o:Options){
    const limit=reportOutcome(compileSessionQuery({last:o.last??'5'}),s.error).count!;
    await presentAttention(await attention(s,q),o,limit,s.output);
}
async function showThreads(s:PatchServices,q:Scope,o:Options){
    presentThreads(await attention(s,q),o,s.output);
}
async function showTaskStatus(s:PatchServices,q:Scope,pattern:string|undefined,o:Options){
    await presentTaskStatus(await attention(s,q),pattern,o,s.output);
}
export function registerPatchCommands<C>(cli:CliTypeclass<C>,root:C,s:PatchServices){
    const task=cli.command(root,'task');cli.description(task,'Manage development tasks');
    registerCommand(cli,task,{name:'start',description:'Create a development thread and an AI starter review ZIP',
        arguments:[{syntax:'<title>',description:'Human-readable task title'}],
        options:[{flags:'--id <id>',description:'Explicit development thread ID (default: derived from title)'},{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([title]:[string],o:Options&{id?:string})=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async context=>{
            if(cli.options<GlobalOptions&{clip?:boolean}>(root).clip)throw Error('task start copies the AI prompt automatically; omit --clip');
            const thread=o.id??taskId(title);
            if(!nonblank(title)||!id(thread))throw Error('Invalid task title or ID; use --id with a valid development thread ID');
            const q=await scope(s,o),a=s.patchAccess;
            const existing=(await threadViews(a,q.root,q.gitDirectory)).find(t=>t.id===thread);
            if(existing)throw Error(duplicateTaskMessage(existing));
            const prepared=await prepareTaskHandover(s,context,q,{project:q.project,id:thread,title},'start');
            await presentTaskHandover(s,prepared,'start',title,thread);
        })});
    registerCommand(cli,task,{name:'restart',description:'Prepare a fresh AI conversation for an existing development thread',
        arguments:[{syntax:'<task>',description:'Exact thread ID or unambiguous task title'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([selector]:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async context=>{
            if(cli.options<GlobalOptions&{clip?:boolean}>(root).clip)throw Error('task restart copies the AI prompt automatically; omit --clip');
            const q=await scope(s,o),threads=await threadViews(s.patchAccess,q.root,q.gitDirectory);
            const thread=restartThread(threads,selector),view=await attention(s,q,threads);
            if(view.headMoved)throw Error('HEAD changed while acquiring task history; retry task restart');
            const prepared=await prepareTaskHandover(s,context,q,{project:q.project,id:thread.id,title:thread.title},'restart',restartContext(view,thread));
            await presentTaskHandover(s,prepared,'restart',thread.title,thread.id);
        })});
    registerCommand(cli,task,{name:'list',description:'List active and closed tasks (lifecycle only)',
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'},{flags:'--json',description:'Structured task identities and lifecycle state'}],
        action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const q=await scope(s,o);
            s.output(formatTaskList(await readTaskList(s.patchAccess,q.root,q.gitDirectory),o.json));
        })});
    registerCommand(cli,task,{name:'status',description:'Overview of active tasks; supply a pattern for detailed task history',
        arguments:[{syntax:'[pattern]',description:'Case-insensitive task title or ID regular expression'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'},{flags:'--json',description:'Structured task status and history'},{flags:'--full',description:'Show detailed histories for active tasks'},{flags:'--full-message',description:'Show complete commit messages'},{flags:'--all',description:'Include closed tasks'}],
        action:async([pattern]:[string|undefined],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>showTaskStatus(s,await scope(s,o),pattern,o))});
    registerCommand(cli,task,{name:'resolve',description:'Resolve the next outstanding delivery: prepare a handover or explain the next action',
        arguments:[{syntax:'[number]',description:'Patch number, session ID, thread/change@attempt, or relative selector -1, -2'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([selector]:[string|undefined],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async c=>{
            if(cli.options<GlobalOptions&{clip?:boolean}>(root).clip)throw Error('task resolve already prepares its own clipboard content; omit --clip');
            const q=await scope(s,o);await resolveTask(s,c,q,selector,await attention(s,q));
        })});
    registerCommand(cli,task,{name:'no-change',description:'Record a completed investigation without a corrective delivery',
        arguments:[{syntax:'<request-session>',description:'Exact task resolve session from the handover'}],
        options:[{flags:'--reason <text>',description:'Evidence explaining why no change is warranted'},{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([requestSession]:[string],o:Options&{reason?:string})=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            const q=await scope(s,o);
            const requests=resolutionActivities(await s.readDeliverySessions(q.root,q.project,q.gitDirectory));
            const result=noChangeResult(requests,requestSession,o.reason);
            await s.recordResolution(q.root,result,async()=>{});
            s.output('Recorded no-change investigation for '+[result,...result.additionalTargets??[]].map(r=>'#'+r.number).join(', ')+' ('+requestSession+'). Failure evidence retained; verification unchanged.\nNext: laoban task resolve (advance to another eligible investigation).\n');
        })});
    registerCommand(cli,task,{name:'ignore',description:'Accept outstanding failures or already-present deliveries without integrating them',
        arguments:[{syntax:'<numbers...>',description:'Patch number, comma-separated numbers, exact failure session ID, or thread/change@attempt'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([selectors]:[string[]],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            if(!selectors?.length)throw Error('Supply a patch number or failure session ID');
            const q=await scope(s,o);await ignoreTasks(s,q,selectors.join(','),await attention(s,q));
        })});
    for(const action of ['close','reopen'] as const){
        registerCommand(cli,task,{name:action,description:action+' an existing development task',
            arguments:[{syntax:'<task>',description:'Exact thread ID or unambiguous task title'}],
            options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
            action:async([selector]:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
                const q=await scope(s,o),a=s.patchAccess;
                await a.lock(q.root,()=>changeThread(a,q.root,s.output,selector,action,undefined,q.gitDirectory,'id-or-title'),q.gitDirectory);
            })});
    }
    const parent=cli.command(root,'patch');cli.description(parent,'Receive and manage AI deliveries');
    cli.helpAfter(parent,'\nEveryday: patch receive, patch status, patch threads.\nAdvanced recovery and compatibility commands are documented in the patch README.\nUse patch status --all for delivery history.');
    registerPlannerDiagnostic(cli,root,parent,s,q=>attention(s,q));
    registerImpactDiagnostic(cli,root,parent,s);
    const threadCommand=registerCommand(cli,parent,{name:'thread',description:'Inspect changes to integration history since the thread last delivered',
        arguments:[{syntax:'<id>',description:'Development thread ID'}],options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([thread]:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            if(!id(thread))throw Error('Invalid development thread ID');
            const q=await scope(s,o),view=await attention(s,q);
            const t=view.threads.find(t=>t.id===thread),outstanding=view.items.filter(i=>i.thread===thread&&!isIgnored(i));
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
                const q=await scope(s,o);await s.patchAccess.lock(q.root,()=>changeThread(s.patchAccess,q.root,s.output,thread,action,o.title,q.gitDirectory),q.gitDirectory);
            })});
    }
    for(const name of ['status','inbox','receive','verify','commit','discard','threads'] as const){
        registerCommand(cli,parent,{name,hidden:['inbox','verify','commit','discard'].includes(name),description:{status:'Show outstanding deliveries and project verification',inbox:'Inspect incoming and pending deliveries',receive:'Integrate incoming deliveries in arrival order and verify their commits',verify:'Recheck the last delivered revision at HEAD',commit:'Recover an interrupted delivery',discard:'Discard the unmodified pending delivery',threads:'List development threads and outstanding work'}[name],
            options:[{flags:'--directory <path>',description:'Directory within the target Git project'},
                ...(['inbox','receive'].includes(name)?[{flags:'--file <path>',description:'Explicit delivery ZIP'}]:[]),...(name==='receive'?[{flags:'--defer-check',description:'Integrate deliveries without starting verification; check later'}]:[]),...(['inbox','receive','status'].includes(name)?[{flags:'--full',description:'Show manifest, revision and applicability details'}]:[]),
                ...(['status','inbox','threads'].includes(name)?[{flags:'--json',description:'Emit structured states'}]:[]),...(name==='inbox'?[{flags:'--all',description:'Include integrated, superseded and other-project deliveries in the scan window'}]:[]),...(name==='threads'?[{flags:'--all',description:'Include closed threads without outstanding work'}]:[]),...(name==='status'?[{flags:'--full-message',description:'Show complete commit messages'},{flags:'--all',description:'Show all recorded delivery sessions'},{flags:'--last <count>',description:'Recent outcomes per section (default: 5); with --all/--failed, limit raw sessions'},{flags:'--failed',description:'Show only failed delivery sessions'}]:[])],
            action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async c=>{
                const q=await scope(s,o);
                if(name==='status'){if(o.all||o.failed)s.output(await s.deliveryHistory(q.root,o,q.project,q.gitDirectory));else await showAttention(s,q,o);}
                else if(name==='inbox'){
                    const threads=await threadViews(s.patchAccess,q.root,q.gitDirectory);
                    const facts=threads.some(t=>t.revision===q.head)?await acquireAttentionEvidence(s,q,threads,o):undefined;
                    const candidates=relevant(facts?.candidates??await scan(s,q,o),o);
                    const rebases=facts?.rebases??(candidates.some(r=>r.manifest&&['new','conflict'].includes(r.state))?rebaseEvidence(await s.readDeliverySessions(q.root,q.project,q.gitDirectory),parseManifest):[]);
                    const rows=annotateRequestedRebases(candidates,rebases),r=facts?facts.receipt:parseReceipt(await s.patchAccess.readReceipt(q.root,q.gitDirectory));
                    const checks=(facts?.threads??threads).filter(t=>t.revision===q.head).map(t=>({thread:t.id,revision:q.head,state:t.check?.state??'unverified'}));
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
                    },q.gitDirectory);
                    if(name==='discard'){await transaction();return;}
                    await s.recordDelivery(q.root,name,result,async session=>{
                        const job=await transaction(session);
                        await captureIntegrationImpact(s.impactService,q.root,result,session,c);
                        if(name==='receive'&&o.deferCheck&&job?.kind==='verify')await deferVerification(s,result,session);
                        else await afterTransaction(s,c,q,job,result,session,o.full,undefined,name==='receive');
                    });
                }
            })});
    }
}

export {patchSessions} from './patch-sessions';
export {planResolution} from './planner/resolution-planner';
import {registerPlannerDiagnostic} from './planner/diagnostic';
import type {RevisionHistory} from './planner/history';

export {compactDeliveryHistoryRecord} from './evidence/impact-record';

export {registerOnboardCommands} from './onboard-command';
export type {OnboardAccess,OnboardServices} from './onboard-command';

export {deliveryInspectionQuery} from './inspection';
export {registerReleaseCommands} from './releases/command';
export type {ReleaseCommandServices} from './releases/command';
export {acquireReleaseHistory} from './releases/acquire';
export type {ReleaseAccess} from './releases/acquire';
export {releaseHistory,releaseTags} from './releases/history';
export type {ReleaseHistory,ReleaseSnapshot,ReleaseComparison,ReleaseTag,ReleaseCommit,Release} from './releases/history';
export {releaseNotesPrompt} from './releases/presentation';
export {releaseNotesPath} from './releases/notes';
