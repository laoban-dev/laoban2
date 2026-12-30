import {isDocumentObject} from '@laoban/config-discovery';
import {sessionHistoryRow} from '@laoban/command-history';
import {selectSessionHistory} from '@laoban/session';
import type {DeliveryHistoryRecord} from './index';
import {assessDelivery,assessDeliveryRecords,recordedDelivery} from './delivery/assessment';
import type {DeliveryAssessment,DeliveryAssessments} from './delivery/assessment';
export {recordedDelivery,completedDeliveryCheck} from './delivery/assessment';
import type {VerificationBatch} from './delivery/verification-batch';
import type {ChangeManifest} from './delivery/manifest';

export type VerificationState='passed'|'failed'|'inconclusive'|'pending'|'unverified';
export interface Verification {
    assessment?:DeliveryAssessment;
    revision:string;state:VerificationState;completed?:string|null|undefined;batch?:VerificationBatch|undefined;session?:string|undefined;filename?:string|undefined;archive?:string|undefined;failureReport?:string|undefined;thread?:string|undefined;subject?:string|undefined;
}
export interface RebaseEvidence {
    session:string;filename:string;manifest:ChangeManifest;archive?:string|undefined;subject?:string|undefined;
}
const str=(x:unknown)=>typeof x==='string'?x:undefined;
const sha=(x:unknown):x is string=>typeof x==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x);
/** Compatibility projection; real session consumers retain the assessment. */
export function deliveryObservationState(d:Record<string,unknown>,live:boolean,timedOut=false):string{
    return assessDelivery(d,live,timedOut).result.state;
}
export function verificationEvidence(records:readonly DeliveryHistoryRecord[],includePartialPasses=false,assessments:DeliveryAssessments=assessDeliveryRecords(records)):Verification[]{
    return selectSessionHistory(records,()=>true,null)
        .flatMap<Verification>(r=>{
            const d=recordedDelivery(r);
            const assessment=assessments.get(r.session),checkedAt=assessment?.checkedAt;
            if((r.timedOut||!r.completed)&&!checkedAt)return [];
            if(d&&assessment&&sha(d.revision)&&(typeof d.check==='boolean'||d.patchCheck===true)){
                const manifest=isDocumentObject(d.manifest)?d.manifest:undefined;
                const batch=assessment.batch;
                return [{revision:d.revision,...(batch?{batch}:{}),assessment,state:assessment.result.verification,session:r.session,completed:checkedAt??r.completed,filename:str(d.filename),archive:str(d.archive),failureReport:str(d.failureReport),
                    thread:isDocumentObject(manifest?.thread)?str(manifest.thread.id):undefined,subject:str(d.subject)}];
            }
            // Only an unfiltered, whole-project check with clean, identical Git
            // snapshots is positive revision proof. A clean partial failure is still negative evidence.
            const row=sessionHistoryRow(r),inv=isDocumentObject(r.invocation)?r.invocation:undefined;
            const meta=isDocumentObject(inv?.metadata)?inv.metadata:undefined;
            const selection=isDocumentObject(meta?.selection)?meta.selection:undefined;
            const options=isDocumentObject(inv?.options)?inv.options:undefined;
            const full=selection?.all===true&&!['module','component','project','folder'].some(k=>selection[k]!==undefined)&&options?.mode!=='failing';
            if(row.command!=='check'||r.succeeded===true&&!full&&!includePartialPasses||
                row.git?.kind!=='repository'||row.git.dirty||!sha(row.git.commitSha)||row.gitAtEnd?.kind!=='repository'||
                row.gitAtEnd.dirty||row.gitAtEnd.commitSha!==row.git.commitSha||r.succeeded===null)return [];
            return [{revision:row.git.commitSha,state:r.succeeded?'passed':'failed',session:r.session,completed:r.completed}];
        }).sort((a,b)=>(b.completed??'').localeCompare(a.completed??''));
}
export function rebaseEvidence(records:readonly DeliveryHistoryRecord[],parse:(m:unknown)=>ChangeManifest):RebaseEvidence[]{
    return selectSessionHistory(records,()=>true,null).flatMap(r=>{
        const d=recordedDelivery(r);
        if(!d||d.patchCheck!==false||typeof d.filename!=='string')return [];
        // Old sessions had no identity. Their downloads still show in the inbox;
        // never guess an identity from a filename after the download disappeared.
        try{return [{session:r.session,filename:d.filename,manifest:parse(d.manifest),archive:str(d.archive),subject:str(d.subject)}];}
        catch{return [];}
    }).sort((a,b)=>b.manifest.change.attempt-a.manifest.change.attempt);
}
export const checkedRevision=(e:Verification)=>e.batch?.revision??e.revision;
// An inconclusive result cannot erase definitive proof. Shared verification is
// authoritative only while its owner session remains available.
const prefer=(previous:Verification|undefined,e:Verification)=>!previous||
    (['inconclusive','unverified'].includes(previous.state)&&['passed','failed'].includes(e.state));
const retainedEvidence=(evidence:readonly Verification[])=>{
    const owners=new Set(evidence.filter(e=>e.batch&&e.session===e.batch.session).map(e=>e.session));
    return evidence.filter(e=>!e.batch||owners.has(e.batch.session));
};
export function latestSessionVerification(evidence:readonly Verification[]):Map<string,Verification>{
    const latest=new Map<string,Verification>();
    for(const e of retainedEvidence(evidence)){
        if(e.batch&&e.session!==e.batch.session)continue;
        const revision=checkedRevision(e);
        if(prefer(latest.get(revision),e))latest.set(revision,e);
    }
    return latest;
}
export async function unresolvedVerification(evidence:readonly Verification[],head:string,
    isAncestor:(a:string,b:string)=>Promise<boolean>):Promise<{current:VerificationState;rows:Verification[];session?:string|undefined}>{
    const cache=new Map<string,Promise<boolean>>();
    const ancestor=(a:string,b:string)=>{
        if(a===b)return Promise.resolve(true);
        const key=a+'/'+b;let result=cache.get(key);
        if(!result){result=isAncestor(a,b);cache.set(key,result);}
        return result;
    };
    const current=latestSessionVerification(evidence).get(head);
    // A full pass at HEAD covers every reachable delivery. Shared evidence
    // is proof of the actual checked revision, not each intermediate tree.
    if(current?.state==='passed')return {current:'passed',rows:[],session:current.batch?.session??current.session};
    const latest=new Map<string,Verification>();
    const proofs=new Map<string,Verification>();
    for(const e of retainedEvidence(evidence)){
        if(!await ancestor(checkedRevision(e),head))continue;
        const checked=checkedRevision(e);
        if((!e.batch||e.session===e.batch.session)&&prefer(proofs.get(checked),e))proofs.set(checked,e);
        const key=e.revision+'/'+checked;
        if(prefer(latest.get(key),e))latest.set(key,e);
    }
    const reachable=[...latest.values()];
    const verified=[...proofs.values()].filter(e=>e.state==='passed'),rows:Verification[]=[];
    for(const e of reachable){
        if(e.state==='passed')continue;
        let resolved=false;
        for(const pass of verified)if(await ancestor(checkedRevision(e),checkedRevision(pass))){resolved=true;break;}
        if(!resolved)rows.push(e);
    }
    return {current:current?.state??'unverified',rows,...(current?{session:current.batch?.session??current.session}:{})};
}
