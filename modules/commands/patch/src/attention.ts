import {isDocumentObject} from '@laoban/config-discovery';
import {sessionHistoryRow} from '@laoban/command-history';
import {selectSessionHistory} from '@laoban/session';
import type {SessionHistoryRecord} from '@laoban/session';
import {readVerificationBatch} from './delivery/verification-batch';
import type {VerificationBatch} from './delivery/verification-batch';
import type {ChangeManifest} from './delivery/manifest';

export type VerificationState='passed'|'failed'|'inconclusive'|'pending'|'unverified';
export interface Verification {
    revision:string;state:VerificationState;completed?:string|null|undefined;batch?:VerificationBatch|undefined;session?:string|undefined;filename?:string|undefined;archive?:string|undefined;failureReport?:string|undefined;thread?:string|undefined;subject?:string|undefined;
}
export interface RebaseEvidence {
    session:string;filename:string;manifest:ChangeManifest;archive?:string|undefined;subject?:string|undefined;
}
const str=(x:unknown)=>typeof x==='string'?x:undefined;
const sha=(x:unknown):x is string=>typeof x==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x);
const delivery=(r:SessionHistoryRecord)=>{
    const d=isDocumentObject(r.completionMetadata)?r.completionMetadata.delivery:undefined;
    return isDocumentObject(d)?d:undefined;
};
// Session start order is not completion order: parallel checks can finish out of order.
export function verificationEvidence(records:readonly SessionHistoryRecord[],includePartialPasses=false):Verification[]{
    return selectSessionHistory(records,()=>true,null)
        .sort((a,b)=>(b.completed??'').localeCompare(a.completed??''))
        .flatMap<Verification>(r=>{
            if(r.timedOut)return [];
            const d=delivery(r);
            if(d&&sha(d.revision)&&(typeof d.check==='boolean'||d.patchCheck===true)){
                const manifest=isDocumentObject(d.manifest)?d.manifest:undefined;
                const git=sessionHistoryRow(r).gitAtEnd;
                const batch=readVerificationBatch(d.batch);
                const validBatch=d.batch===undefined||!!batch?.members.some(m=>m.revision===d.revision&&m.session===r.session);
                const checked=batch?.revision??d.revision;
                return [{revision:d.revision,...(batch?{batch}:{}),state:d.headMoved===true||!validBatch?'inconclusive':
                    typeof d.check!=='boolean'?'unverified':d.workerRevision!==checked&&git?.kind==='repository'&&(git.dirty||git.commitSha!==checked)?'inconclusive':
                    d.check?'passed':'failed',session:r.session,completed:r.completed,filename:str(d.filename),archive:str(d.archive),failureReport:str(d.failureReport),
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
        });
}
export function rebaseEvidence(records:readonly SessionHistoryRecord[],parse:(m:unknown)=>ChangeManifest):RebaseEvidence[]{
    return selectSessionHistory(records,()=>true,null).flatMap(r=>{
        const d=delivery(r);
        if(!d||d.patchCheck!==false||typeof d.filename!=='string')return [];
        // Old sessions had no identity. Their downloads still show in the inbox;
        // never guess an identity from a filename after the download disappeared.
        try{return [{session:r.session,filename:d.filename,manifest:parse(d.manifest),archive:str(d.archive),subject:str(d.subject)}];}
        catch{return [];}
    }).sort((a,b)=>b.manifest.change.attempt-a.manifest.change.attempt);
}
export const checkedRevision=(e:Verification)=>e.batch?.revision??e.revision;
export async function unresolvedVerification(evidence:readonly Verification[],head:string,
    isAncestor:(a:string,b:string)=>Promise<boolean>):Promise<{current:VerificationState;rows:Verification[];session?:string|undefined}>{
    const cache=new Map<string,Promise<boolean>>();
    const ancestor=(a:string,b:string)=>{
        if(a===b)return Promise.resolve(true);
        const key=a+'/'+b;let result=cache.get(key);
        if(!result){result=isAncestor(a,b);cache.set(key,result);}
        return result;
    };
    // Latest completed evidence per revision. An inconclusive check is not
    // allowed to erase a definitive result for the same revision.
    const prefer=(previous:Verification|undefined,e:Verification)=>!previous||
        (['inconclusive','unverified'].includes(previous.state)&&['passed','failed'].includes(e.state));
    let current:Verification|undefined;
    for(const e of evidence)if(checkedRevision(e)===head&&prefer(current,e))current=e;
    // A full pass at HEAD covers every reachable delivery. Shared evidence
    // is proof of the actual checked revision, not each intermediate tree.
    if(current?.state==='passed')return {current:'passed',rows:[],session:current.batch?.session??current.session};
    const latest=new Map<string,Verification>();
    const proofs=new Map<string,Verification>();
    for(const e of evidence){
        if(!await ancestor(checkedRevision(e),head))continue;
        const checked=checkedRevision(e);
        if(prefer(proofs.get(checked),e))proofs.set(checked,e);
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
