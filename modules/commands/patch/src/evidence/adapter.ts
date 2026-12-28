import {isDocumentObject} from '@laoban/config-discovery';
import {isGitSnapshot} from '@laoban/module-discovery';
import type {StatusRecord} from '@laoban/session';
import type {DeliveryHistoryRecord} from '../index';
import {taskPatches,recordedDelivery,resolutionActivities} from '../task-activity';
import {parseManifest} from '../delivery/manifest';
import {sha} from '../delivery/validation';
import {checkedRevision,verificationEvidence} from '../attention';
import {readIntegrationImpact} from './impact-record';
import {checkObservations} from './check-observations';
import type {PlannerEvidence,IntegrationFact,AdmissionFact,VerificationFact,CheckFact} from './contract';

/** Existing session records are the authority; do not invent graphs for old
 * deliveries. Details of a shared check belong only to its actual owner. */
export function normalisePlannerEvidence(records:readonly DeliveryHistoryRecord[],observations:readonly StatusRecord[],project:string,
    wholeProjectSessions:ReadonlyMap<string,string>=new Map(),blockedBySession:ReadonlyMap<string,readonly CheckFact[]>=new Map()):PlannerEvidence{
    const bySession=new Map(records.map(r=>[r.session,r])),patches=taskPatches(records,parseManifest,project);
    const taskByKey=new Map(patches.flatMap(p=>p.manifest?[[p.key,p.manifest.thread] as const]:[]));
    const patchBySession=new Map(patches.map(p=>[p.session,p]));
    const integrations:IntegrationFact[]=[],admissions:AdmissionFact[]=[];
    for(const patch of patches){
        const raw=bySession.get(patch.session),d=raw&&recordedDelivery(raw);
        if(!d)continue;
        const revision=sha(patch.revision)?patch.revision:null,parent=sha(d.parentRevision)?d.parentRevision:null;
        const title=patch.manifest?.thread??taskByKey.get(patch.key);
        const task=title?{task:title}:{};
        if(revision&&d.patchCheck===true){
            integrations.push({...task,session:patch.session,key:patch.key,number:patch.number,attempt:patch.manifest?.change.attempt??null,
                revision,parent,...(patch.started?{started:patch.started}:{}),...(patch.completed?{completed:patch.completed}:{}),...(patch.manifest?.resolves?.length?{resolves:patch.manifest.resolves}:{}),...readIntegrationImpact(d.impact,parent,revision)});
        }
        if(patch.manifest&&(patch.state==='ignored — present'||d.patchCheck===false||revision&&d.patchCheck===true)){
            admissions.push({...task,session:patch.session,key:patch.key,number:patch.number,attempt:patch.manifest.change.attempt,
                outcome:patch.state==='ignored — present'?'ignored-present':d.patchCheck===false?'rebase':'integrated',revision,supersedes:patch.manifest.supersedes??[]});
        }
    }
    const verification=new Map<string,VerificationFact>();
    const allowed=records.filter(r=>{
        const d=recordedDelivery(r);
        if(!d?.manifest)return true;
        try{return parseManifest(d.manifest).project===project;}catch{return false;}
    });
    for(const v of verificationEvidence(allowed,true)){
        const session=v.batch?.session??v.session;
        if(!session)continue;
        const owner=bySession.get(session),revision=checkedRevision(v),key=session+'/'+revision;
        // An intermediate batch member repeating the owner's outcome cannot
        // create a second observation or substitute for missing owner evidence.
        if(v.batch&&v.session!==session)continue;
        if(verification.has(key))continue;
        const delivery=owner&&recordedDelivery(owner);
        const completion=isDocumentObject(owner?.completionMetadata)?owner.completionMetadata.git:undefined;
        const pinned=!delivery||delivery.headMoved===false&&(delivery.workerDispatch===true?
            delivery.workerRevision===revision:cleanRevision(completion)===revision);
        const outcome=v.state==='passed'||v.state==='failed'?pinned?v.state:'inconclusive':v.state==='inconclusive'?'inconclusive':owner?.completed||owner?.timedOut?'unverified':'pending';
        const observed=checkObservations(observations,session,project),blocked=blockedBySession.get(session)??[];
        const checks=blocked.length?{kind:'known' as const,value:[...(observed.kind==='known'?observed.value:[]),...blocked]}:observed;
        const patch=patchBySession.get(session);
        const task=patch&&(patch.manifest?.thread??taskByKey.get(patch.key));
        const identity=patch&&patch.revision===revision?{delivery:{session,key:patch.key,number:patch.number,...(task?{task}:{})}}:{};
        verification.set(key,{session,revision,...identity,...(v.batch?{batch:v.batch}:{}),completed:owner?.completed??null,outcome,
            // The delivery verifier contract always runs the unfiltered project check.
            // New receipts explicitly record that scope even for a remote result.
            wholeProject:wholeProjectSessions.get(session)===revision||pinned&&delivery?.verificationScope==='whole-project'&&!wholeProjectSessions.has(session),
            checks:outcome==='inconclusive'||outcome==='pending'||outcome==='unverified'?{kind:'missing',reasons:['No definitive revision observation']}:checks});
    }
    // A standalone check has no delivery event. An active marker records
    // unfinished work, not a heartbeat or proof that a process is still alive.
    for(const r of records){
        if(!r.active||r.completed||r.timedOut)continue;
        const inv=isDocumentObject(r.invocation)?r.invocation:undefined;
        const meta=isDocumentObject(inv?.metadata)?inv.metadata:undefined;
        const revision=meta?.command==='check'?cleanRevision(meta.git):undefined;
        if(revision)verification.set(r.session+'/'+revision,{session:r.session,revision,completed:null,outcome:'pending',
            wholeProject:false,checks:{kind:'missing',reasons:['Check has no completed result']}});
    }
    // Unfinalised integrations are pending only until the session times out.
    for(const i of integrations){
        const owner=bySession.get(i.session);
        if(owner?.completed||verification.has(i.session+'/'+i.revision))continue;
        verification.set(i.session+'/'+i.revision,{session:i.session,revision:i.revision,completed:null,outcome:owner?.timedOut?'unverified':'pending',
            wholeProject:false,checks:{kind:'missing',reasons:[owner?.timedOut?'Session timed out without completion evidence':'Integration not finalised']}});
    }
    return {integrations,admissions,verification:[...verification.values()],investigations:resolutionActivities(records).map(r=>({
        session:r.session,targetSession:r.targetSession,key:r.key,number:r.number,kind:r.ignored?'ignored':r.noChange?'no-change':r.copied?'requested':'unconfirmed',
        ...(r.started?{started:r.started}:{}),...(r.completed?{completed:r.completed}:{}),...(r.failureIds?{failureIds:r.failureIds}:{}),...(r.sourceRevision?{sourceRevision:r.sourceRevision}:{}),
        ...(r.checkedRevision?{checkedRevision:r.checkedRevision}:{}),
        ...(r.noChange?{evidence:r.noChange.reason,requestSession:r.noChange.requestSession}:{})
    }))};
}

/** Only explicit coverage acquired by the actual invocation counts. Older
 * sessions and worker results without invocation metadata stay unknown. */
export function wholeProjectRevision(invocation:unknown):string|undefined{
    if(!isDocumentObject(invocation)||!isDocumentObject(invocation.metadata))return;
    const m=invocation.metadata,git=m.git;
    if(m.command==='check'&&m.wholeProject===true)return cleanRevision(git);
}

function cleanRevision(value:unknown):string|undefined{
    if(isGitSnapshot(value)&&value.kind==='repository'&&!value.dirty&&sha(value.commitSha))return value.commitSha;
}
