import type {CorrectionAssessment} from './planner/corrections';
import {isRequested,isInvestigated,resolutionReceipt} from './attention-receipts';
import type {PatchServices,AttentionItem,DeliveryResult} from './index';
import type {ExecutionContext} from '@laoban/observability';
import {isDocumentObject} from '@laoban/config-discovery';
import type {Scope} from './project-scope';
import type {ResolutionResult,ResolutionTarget,TaskPatch,ResolutionLink} from './task-activity';
import {itemTask,formatNextAction} from './attention-actions';
import {canResolve,ignoreDecisions,investigationMembers,resolutionDecision} from './attention-selection';
import {resolutionAction} from './attention-outcomes';
import {headAdvice} from './task-overview-model';
import {formatHeadAdvice} from './task-overview';
import type {VerificationState} from './attention';
import {reservePatchId} from './patch-id-allocation';
import {logicalKey} from './delivery/manifest';
import {acceptedPresent} from './inbox/present-acceptance';
import {taskPatches} from './task-activity';
import type {ResolutionDecision} from './attention-selection';
import {resolutionContext} from './planner/resolution-handover';
import {parseManifest,sameLogicalChange,resolutionIdentity} from './delivery/manifest';
import type {ResolutionReference} from './delivery/manifest';
import {decodeUtf8,handoverMember} from './delivery/package';
import type {Member} from './delivery/package';
import {discover} from './inbox/discovery';
import {reason} from './diagnostics';
import type {ResolutionPlan} from './planner/resolution-planner';
import type {PlannerEvidence} from './evidence/contract';

interface AttentionView {
    readonly items:readonly AttentionItem[];
    readonly history:readonly TaskPatch[];
    readonly links?:readonly ResolutionLink[];
    readonly plan:ResolutionPlan|undefined;
    readonly decision?:ResolutionDecision;
    readonly commits:ReadonlyMap<string,string>;
    readonly normalised:PlannerEvidence|undefined;
    readonly check?:VerificationState;
    readonly dirty?:boolean;
    readonly headMoved?:boolean;
    readonly session?:string|undefined;
}


async function readEvidence(s:PatchServices,path:string|undefined):Promise<Uint8Array|undefined>{
    if(!path)return undefined;
    try{return await s.configFiles.inspect(path)==='file'?await s.configFiles.readBytes(path):undefined;}catch{return undefined;}
}
export async function ignoreTasks(s:PatchServices,q:Scope,selector:string,view:AttentionView){
    for(const decision of ignoreDecisions(view,selector)){
        if(decision.kind==='failure'){
            const result=decision.receipt;
            await s.recordResolution(q.root,result,async()=>{});
            s.output('Ignored #'+result.number+' — '+result.filename+' (failure retained in history; verification unchanged).\n');
        }else{
            const item=decision.item,manifest=item.manifest!,a=s.patchAccess;
            await a.lock(q.root,async()=>{
                if(await a.head(q.root)!==q.head||await a.status(q.root)||await a.readReceipt(q.root,q.gitDirectory))
                    throw Error('Repository changed or has pending work; run task resolve again');
                const records=await s.readDeliverySessions(q.root,q.project,q.gitDirectory);
                if(acceptedPresent(taskPatches(records,parseManifest,q.project),manifest))return;
                const result:DeliveryResult={};
                await s.recordDelivery(q.root,'ignore',result,async session=>{
                    await reservePatchId(s,q,logicalKey(manifest),result,session);
                    Object.assign(result,{manifest,filename:item.filename,subject:item.subject,message:item.message,ignoredPresent:true});
                });
                s.output('Ignored #'+result.patchNumber+' — '+item.filename+' (present evidence retained; no integration or verification recorded).\n');
            },q.gitDirectory);
        }
    }
}
export async function resolveTask(s:PatchServices,c:ExecutionContext,q:Scope,selector:string|undefined,view:AttentionView){
    const a=s.patchAccess;
    if(selector){
        const targets=(c:CorrectionAssessment)=>String(c.target.number)===selector||c.target.session===selector;
        const matched=view.plan?.corrections.filter(targets);
        if(matched?.length&&!view.items.some(i=>canResolve(i)&&(String(i.number)===selector||i.session===selector))){
            const correction=view.plan?.pendingCorrections.filter(targets).at(-1)??matched.at(-1)!;
            s.output('Patch #'+correction.target.number+' already has integrated correction #'+correction.response.number+
                (correction.proof?' — affected failure verified by '+correction.proof.session:' — awaiting verification of the affected scope')+
                '. No new resolution requested.\nUse patch status for current actions.\n');
            if(view.plan?.pendingCorrections.some(targets))s.output('Next: laoban check --all --build\n');
            return;
        }
    }
    const decision=resolutionDecision(view),chosen={...view,decision};
    const action=resolutionAction(chosen,decision,selector);
    if(action.kind==='guide'){
        const {item,action:next}=action.outcome;
        s.output((item.number===undefined?'':'#'+item.number+' — ')+itemTask(item)+'\n'+item.filename+' — '+item.state+'\n'+
            (item.reason?item.reason+'\n':'')+'Next: '+formatNextAction(next)+'\n');
        return;
    }
    const selected=action.kind==='handover'?action.item:undefined;
    if(!selected){
        const prepared=view.items.filter(i=>canResolve(i)&&isRequested(i));
        const investigated=view.items.filter(i=>canResolve(i)&&isInvestigated(i));
        if(!prepared.length&&!investigated.length){
            if([...decision.responses.covered].some(canResolve)){
                s.output('No new resolution requests. An answer has been received; use patch status for current actions.\n');
                return;
            }
            if(decision.selectable.length){s.output('No new resolution requests. Inspect outstanding evidence with patch status.\n');return;}
            if(view.check!==undefined){
                s.output('No outstanding delivery actions.\n'+formatHeadAdvice(headAdvice({check:view.check,dirty:!!view.dirty,headMoved:!!view.headMoved,session:view.session}))+'\n');
                return;
            }
            throw Error('No matching outstanding failed delivery; use patch status to see actions');
        }
        const numbers=(items:readonly AttentionItem[])=>[...new Set(items.map(i=>'#'+i.number))].join(', ');
        s.output('No new resolution requests.\n'+
            (prepared.length?'Handover already prepared for '+numbers(prepared)+'.\n':'')+
            (investigated.length?'Investigation completed (no change) for '+numbers(investigated)+'. Failure remains unresolved; inspect other candidates or the failed check (patch status).\n':'')+
            'Use task resolve <number> to deliberately prepare one again.\n');
        return;
    }
    const i=selected,number=i.number!,targetSession=i.session!;
    const members=investigationMembers(chosen,i,selector!==undefined);
    const rowFor=(member:AttentionItem)=>view.history.find(r=>r.session===(member.deliverySession??member.session))??view.history.find(r=>r.key===member.key);
    const row=rowFor(i);
    const target=(member:AttentionItem):ResolutionTarget=>({targetSession:member.session!,key:member.key!,number:member.number!,task:member.thread,
        title:member.title,filename:member.filename,attempt:member.attempt,revision:member.revision,
        failureIds:member.failureIds,checkedRevision:member.checkedRevision??member.revision});
    const result:ResolutionResult={...target(i),copied:false,...(members.length>1?{additionalTargets:members.slice(1).map(target)}:{})};
    s.output(members.length>1?'Selected investigation — '+itemTask(i)+' — '+members.map(m=>'#'+m.number).join(', ')+'\n'+
        members.map(m=>'  #'+m.number+' '+m.filename).join('\n')+'\nShared failed check: '+targetSession+'\n':
        'Selected '+(selector===undefined?(i.checkedRevision&&i.failureIds?.length?'next investigation candidate ':'most recent outstanding failure '):selector.startsWith('-')?'previous outstanding failure ':'')+'#'+number+' — '+itemTask(i)+'\n'+
        i.filename+' — '+i.state+' ('+targetSession+')\n');
    await s.recordResolution(q.root,result,async resolutionSession=>{
        s.output('Session: '+resolutionSession+'\n');
        const head=await a.head(q.root);
        if(head!==q.head)throw Error('HEAD changed since planning; run task resolve again.');
        if(!await a.status(q.root))result.sourceRevision=head;
        const manifest=row?.manifest;
        const rebase=i.state==='rebase required';
        const reportPath=i.failureReport??(i.checkedRevision?s.configFiles.paths.join(q.root,'.laoban','sessions',targetSession,'laoban-failure-'+targetSession+'.md'):undefined);
        const context=resolutionContext(i,view.plan,view.commits,view.normalised?.integrations,members);
        const report=await readEvidence(s,reportPath);
        if(report)result.failureReport=reportPath;
        const currentRefs:ResolutionReference[]=members.map(m=>({number:m.number!,session:m.session!,key:m.key!}));
        const refs=[...new Map([...members.flatMap(m=>rowFor(m)?.manifest?.resolves??[]).filter(r=>rebase||!view.plan?.corrections.some(c=>c.proof&&
            resolutionIdentity(c.target)===resolutionIdentity(r))),...currentRefs].map(r=>[resolutionIdentity(r),r])).values()];
        const resolutionYaml='resolves:\n'+refs.map(r=>'  - number: '+r.number+'\n    session: '+r.session+'\n    key: '+r.key+'\n').join('');
        const grouped=members.length>1;
        const deliveryDetails=grouped?'Candidate deliveries in this conversation:\n'+members.map(m=>
            '- Patch #'+m.number+': '+m.filename+' — '+m.key+'\n  Integrated revision: '+(m.revision??'unknown')+
            '\n  Commit: '+(m.subject??'unknown')+'\n  Failure identities: '+m.failureIds?.join(', ')).join('\n')+'\n':
            'Patch #'+number+': '+i.filename+'\nChange: '+(i.change??manifest?.change.id??'unknown')+'\n'+
            (i.revision?'Integrated revision: '+i.revision+'\n':'')+(i.subject?'Commit: '+i.subject+'\n':'');
        const prompt='Laoban task: '+itemTask(i)+'\nProject: '+q.project+'\n'+
            'Development thread: '+(i.thread??'unknown')+'\n'+deliveryDetails+
            'Original session: '+targetSession+'\nCurrent Git SHA: '+head+'\n'+
            (!rebase&&result.checkedRevision?'Checked revision: '+result.checkedRevision+'\nVerification session: '+targetSession+'\n'+
                (i.failureScopes?.length?'Affected failure evidence: '+[...new Set(members.flatMap(m=>m.failureScopes??[]))].join('; ')+'\n':'')+
                (i.candidateNumbers?.length?'Candidate deliveries: '+i.candidateNumbers.map(n=>'#'+n).join(', ')+'\n':''):'')+
            (grouped?'Investigate these deliveries together; only correct defects attributable to this conversation. The same symptom may have candidates in other conversations.\n':'')+
            (!rebase?'Examine your contribution to the failure. Correct defects attributable to your change, but do not modify unrelated functionality to compensate for another delivery.\n':'')+
            context+
            (rebase?'Rebase the original delivery against the attached current source. Keep the project, thread and change IDs and supersedes list; increment attempt to '+((i.attempt??manifest?.change.attempt??1)+1)+'.\n':
                i.state==='check inconclusive'?'Verification is inconclusive, not proof of a software defect. Investigate the evidence and establish a definitive check before proposing a code fix. The original commit is retained.\n':
                'Investigate the reported verification failure. '+(grouped?'This does not establish that any candidate caused the failure. The original commits are retained; ':'This does not establish that this patch caused the failure. The original commit is retained; ')+'fix forward with a new change ID in the same development thread.\n')+
            (!rebase&&result.sourceRevision&&result.failureIds?.length?'If you determine no change is warranted for the entire requested scope, report the reason and evidence to the developer instead of returning a ZIP. Record that investigation with laoban task no-change '+resolutionSession+' --reason "<reason>". It does not clear the failure.\n':'')+
            'If a code change is required, return a Laoban delivery ZIP following the project AI_DELIVERY.md instructions.\n'+
            'Include the following in change.yaml to link this response to the exact failed delivery or deliveries. Preserve inherited references on rebase; for a fix forward retain earlier references only if still addressed. Do not change reference values.\n'+
            (grouped?'For a correction addressing only part of the commissioned scope, include only the candidate references that the change addresses and report the remaining investigation findings separately.\n':'')+resolutionYaml;
        let extra='';
        let optionalArchive:string|undefined;
        if(!rebase&&report){
            for(const path of [resolutionReceipt(i)?.archive,i.archive])if(path){
                try{if(await s.configFiles.inspect(path)==='file'){optionalArchive=path;break;}}catch{/* Recreate if the earlier file has gone. */}
            }
        }
        if(rebase||!report||!optionalArchive){
            // Preserve original delivery material, including when the download
            // has been removed. Never construct a missing patch from a subject.
            let members:Member[]=[],reusable:string|undefined;
            if(rebase){
                for(const path of [resolutionReceipt(i)?.archive,i.archive]){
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
        if(result.sourceRevision&&await a.status(q.root))result.sourceRevision=undefined;
        result.copied=true;
        s.output('AI instructions copied to clipboard. Paste into the '+itemTask(i)+' conversation'+(rebase||!report?' after uploading the source ZIP':'')+'.\n');
    });
}
