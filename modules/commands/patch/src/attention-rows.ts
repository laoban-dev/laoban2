import {failureKey} from './evidence/failure-identity';
import type {PatchServices,AttentionItem} from './index';
import type {Scope} from './project-scope';
import type {AttentionEvidence} from './attention-evidence';
import type {ChangeManifest} from './delivery/manifest';
import {parseManifest,logicalKey,sameLogicalChange} from './delivery/manifest';
import {sha,positive} from './delivery/validation';
import {subject,containsChange,containsSupersession,commitTrailers} from './delivery/commit-trailers';
import {checkedRevision} from './attention';
import {assessDeliveryRecords} from './delivery/assessment';
import type {DeliveryAssessments} from './delivery/assessment';
import {checkAttention} from './planner/check-attention';
import {describeFailure} from './planner/format-plan';

/** A live event is historical evidence, not proof of a running process.
 * Terminal admissions and check outcomes belong to their respective domains. */
export function liveDeliveryRows(records:AttentionEvidence['records'],project:string,plan:AttentionEvidence['plan'],
    byManifest:(m:ChangeManifest)=>Pick<AttentionItem,'thread'|'title'|'change'|'attempt'>,assessments:DeliveryAssessments=assessDeliveryRecords(records)){
    const items:AttentionItem[]=[];
    const active:{manifest:ChangeManifest;session:string}[]=[];
    for(const record of records){
        const live=record.liveDelivery,assessment=assessments.get(record.session);
        if(record.completed||record.timedOut||!live||typeof live.filename!=='string'||!assessment||assessment.result.state==='rebase required'||assessment.checkedAt)continue;
        let m:ChangeManifest|undefined;
        try{m=parseManifest(live.manifest);}catch{/* recovery can predate a manifest */}
        if(m&&m.project!==project)continue;
        if(plan?.verified.some(d=>d.session===record.session)||live.patchCheck===true&&plan&&!plan.unverified.some(d=>d.session===record.session))continue;
        if(m)active.push({manifest:m,session:record.session});
        items.push({...(m?byManifest(m):{}),filename:live.filename,session:record.session,
            revision:sha(live.revision)?live.revision:undefined,state:assessment.result.state,
            subject:typeof live.subject==='string'?live.subject:undefined,message:typeof live.message==='string'?live.message:undefined,reason:typeof live.worker==='string'?'Worker: '+live.worker:undefined,
            failureReport:typeof live.failureReport==='string'?live.failureReport:undefined});
    }
    return {items,active};
}

/** Live deliveries, inbox entries and unresolved admissions. Only the
 * legacy history fallback needs Git when the bulk snapshot is unavailable. */
export async function deliveryAttention(s:PatchServices,q:Scope,facts:AttentionEvidence):Promise<AttentionItem[]>{
    const a=s.patchAccess;
    const {threads,records,candidates,rebases,plan,revisionHistory,receipt,history}=facts;
    const items:AttentionItem[]=[];
    const byManifest=(m:ChangeManifest)=>({thread:m.thread.id,title:threads.find(t=>t.id===m.thread.id)?.title??m.thread.title,change:m.change.id,attempt:m.change.attempt});
    const plannedRebases=plan&&new Set([...plan.rebases,...plan.ignoredRebases].map(r=>r.session));
    const {items:liveItems,active}=liveDeliveryRows(records,q.project,plan,byManifest,facts.assessments);
    items.push(...liveItems);
    for(const c of candidates){
        if(['committed','superseded','wrong-project','already-applied','applied','ignored'].includes(c.state))continue;
        const m=c.manifest;if(m&&active.some(r=>sameLogicalChange(r.manifest,m)&&r.manifest.change.attempt===m.change.attempt))continue;
        const e=m&&rebases.find(r=>sameLogicalChange(r.manifest,m)&&r.manifest.change.attempt===m.change.attempt);
        items.push({filename:a.fileName(c.path),state:e?'rebase required':c.state==='new'?'ready':c.state==='conflict'?'rebase required':c.state,
            ...(m?{...byManifest(m),manifest:m}:{}),subject:c.subject,message:c.pkg?.message,reason:c.reason?.split(/\r?\n/)[0],blocker:c.blocker,matchedRevision:c.matchedCommit?.revision,
            ...(e?{session:e.session,archive:e.archive}:{})});
    }
    for(const p of history){
        const m=p.manifest;
        if(p.state!=='ignored — present'||!m||history.some(h=>h.key===p.key&&h.manifest&&h.manifest.change.attempt>m.change.attempt)||
            candidates.some(c=>c.manifest&&sameLogicalChange(c.manifest,m)&&c.manifest.change.attempt>m.change.attempt))continue;
        items.push({...byManifest(m),manifest:m,filename:p.filename,state:'present',ignoredPresent:true,session:p.session,subject:p.subject,message:p.message});
    }
    // A rebase request survives Downloads cleanup. Resolve only by reachable
    // Git trailers or an observed newer attempt, never by matching filenames.
    const seen=new Set<string>();
    for(const r of rebases){
        const m=r.manifest,key=logicalKey(m);if(m.project!==q.project||seen.has(key)||plannedRebases&&!plannedRebases.has(r.session))continue;seen.add(key);
        if(history.some(p=>p.state==='ignored — present'&&p.manifest&&sameLogicalChange(p.manifest,m)&&p.manifest.change.attempt>=m.change.attempt)||active.some(c=>sameLogicalChange(c.manifest,m)&&c.manifest.change.attempt>=m.change.attempt)||candidates.some(c=>c.manifest&&sameLogicalChange(c.manifest,m)&&c.manifest.change.attempt>=m.change.attempt&&c.state!=='wrong-project'))continue;
        const messages=(revisionHistory?.commits??await a.history(q.root,m.change.id,m.thread.id)).map(e=>e.message);
        if(containsChange(messages,m)||containsSupersession(messages,m))continue;
        items.push({...byManifest(m),filename:r.filename,state:'rebase required',session:r.session,archive:r.archive,subject:r.subject});
    }
    if(receipt&&!active.some(r=>sameLogicalChange(r.manifest,receipt.manifest)))items.unshift({...byManifest(receipt.manifest),filename:a.fileName(receipt.path),state:'interrupted — receive to recover',subject:subject(receipt.message),message:receipt.message});
    return items;
}

/** Project verification decisions; retain the legacy thread/commit fallback
 * for sessions that predate the planner. */
export async function verificationAttention(s:PatchServices,q:Scope,facts:AttentionEvidence,deliveryRows:readonly AttentionItem[]):Promise<AttentionItem[]>{
    const a=s.patchAccess;
    const {threads,verification,plan,history,evidence,commits,ancestor,threadDeliveries}=facts;
    const items=[...deliveryRows];
    const routedChecks=new Set<string>();
    for(const e of verification.rows){
        const owner=e.batch?.session??e.session;
        const observed=plan?.failures.filter(f=>owner&&f.observedSessions.includes(owner))??[];
        const scoped=observed.some(f=>f.actionability==='historical'||f.actionability==='investigate'||f.actionability==='insufficient-evidence'&&(f.excludedCandidates.length>0||
            f.uncertainCandidates.some(c=>c.reason==='project-wide-validation')))||plan?.corrections.some(c=>c.failureSession===owner);
        if(e.state==='failed'&&owner&&scoped){
            if(!routedChecks.has(owner)){
                routedChecks.add(owner);
                const original=evidence.find(v=>v.session===owner)??e;
                items.push(...checkAttention({...original,session:owner,revision:checkedRevision(original)},plan,history));
            }
            continue;
        }
        if(e.state==='failed'&&e.session&&!e.filename&&!e.batch){
            items.push(...checkAttention(e,plan,history));continue;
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
        const uncertain=e.state==='failed'&&checkedSession&&(!!e.batch||plan?.failures.some(f=>f.failure.stable&&
            f.observedSessions.includes(checkedSession)&&f.actionability==='insufficient-evidence'));
        items.push({...(uncertain?{inspectSession:checkedSession}:{}),thread:e.thread??thread?.id??trailer,title:thread?.title??threads.find(t=>t.id===(e.thread??trailer))?.title,filename:uncertain&&!e.filename?'laoban check':e.filename??thread?.deliveryFile??'laoban check',
            change,attempt:positive(attempt)?attempt:undefined,revision:e.revision,state:e.state==='failed'?'check failed':e.state==='inconclusive'?'check inconclusive':'check required',
            session:e.session,archive:e.archive,failureReport:e.failureReport,subject:e.subject??subject(message),batch:e.batch,
            ...(uncertain&&e.batch?{checkedRevision:e.batch.revision,candidateNumbers:history.filter(p=>e.batch!.members.some(m=>m.session===p.session&&m.revision===p.revision)).map(p=>p.number),reason:'Shared verification failed; attribution uncertain'}:{}),
            ...(e.state==='failed'&&!e.batch&&observed.length?{failureIds:observed.map(f=>failureKey(f.failure)),failureScopes:observed.map(describeFailure)}:{})});
    }
    for(const t of threads)if(t.check?.state==='pending'&&t.revision&&await ancestor(t.revision,q.head)&&
        !items.some(i=>i.revision===t.revision)&&!plan?.verified.some(i=>i.revision===t.revision)&&verification.current!=='passed'){
        const last=threadDeliveries.get(t.id);
        items.push({thread:t.id,title:t.title,filename:t.deliveryFile??'laoban check',revision:t.revision,state:'check pending',
            change:last?.change,attempt:last?.attempt,message:last?.message,subject:last?subject(last.message):undefined});
    }
    return items;
}
