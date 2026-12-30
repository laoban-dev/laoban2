import {isDocumentObject} from '@laoban/config-discovery';
import {isGitSnapshot} from '@laoban/module-discovery';
import type {GitSnapshot} from '@laoban/module-discovery';
import {namedChain,namedWhen} from '@laoban/records';
import type {NamedAssessment} from '@laoban/records';
import type {DeliveryHistoryRecord} from '../index';
import type {VerificationState} from '../attention';
import {readVerificationBatch} from './verification-batch';
import type {VerificationBatch} from './verification-batch';
import {sha} from './validation';

export const recordedDelivery=(r:DeliveryHistoryRecord)=>{
    const raw=isDocumentObject(r.completionMetadata)?r.completionMetadata.delivery:undefined;
    const final=isDocumentObject(raw)?raw:undefined;
    return r.completed?final??r.liveDelivery:r.liveDelivery??final;
};
export function completedDeliveryCheck(d:Record<string,unknown>|undefined):string|undefined{
    return d&&typeof d.check==='boolean'&&typeof d.headMoved==='boolean'&&typeof d.checkCompletedAt==='string'&&
        Number.isFinite(Date.parse(d.checkCompletedAt))?d.checkCompletedAt:undefined;
}

interface Outcome {
    readonly state:string;
    readonly verification:VerificationState;
}
interface Evidence {
    readonly delivery:Record<string,unknown>;
    readonly live:boolean;
    readonly timedOut:boolean;
    readonly finalised:boolean;
    readonly ignored:boolean;
    readonly checkedAt:string|undefined;
    readonly checked:string|undefined;
    readonly validBatch:boolean;
    readonly git:GitSnapshot|undefined;
}
const rule=(name:string,when:(e:Evidence)=>boolean,state:string,verification:VerificationState)=>
    namedWhen<Evidence,Outcome>(name,when,()=>({state,verification}));
const terminal=(e:Evidence)=>e.finalised||!!e.checkedAt;
const cleanEnd=(e:Evidence)=>e.git?.kind==='repository'&&!e.git.dirty&&e.git.commitSha===e.checked;
const revisionMismatch=(e:Evidence)=>e.delivery.workerDispatch===true?
    !e.checked||e.delivery.workerRevision!==e.checked:!e.checked||!e.checkedAt&&!cleanEnd(e);
const receiptAssessment=namedChain<Evidence,Outcome>('delivery-assessment',[
    rule('ignored-present',e=>e.ignored,'ignored — present','unverified'),
    rule('rebase-required',e=>e.delivery.patchCheck===false,'rebase required','unverified'),
    rule('head-moved',e=>terminal(e)&&e.delivery.headMoved===true,'check inconclusive','inconclusive'),
    rule('invalid-batch',e=>terminal(e)&&!e.validBatch,'check inconclusive','inconclusive'),
    rule('revision-mismatch',e=>terminal(e)&&typeof e.delivery.check==='boolean'&&revisionMismatch(e),'check inconclusive','inconclusive'),
    rule('missing-pin',e=>terminal(e)&&typeof e.delivery.check==='boolean'&&e.delivery.headMoved!==false,'check inconclusive','inconclusive'),
    rule('check-passed',e=>terminal(e)&&e.delivery.check===true,'verified','passed'),
    rule('check-failed',e=>terminal(e)&&e.delivery.check===false,'check failed','failed'),
    rule('session-expired',e=>e.timedOut,'timed-out','unverified'),
    rule('worker-offered',e=>e.live&&e.delivery.patchCheck===true&&e.delivery.workerDispatch===true&&e.delivery.phase==='check offered','check offered','pending'),
    namedWhen('integrated-without-result',e=>e.delivery.patchCheck===true,e=>({state:'check pending',verification:e.finalised?'unverified':'pending'})),
    namedWhen('not-integrated',()=>true,e=>({state:e.live?(typeof e.delivery.phase==='string'?e.delivery.phase:'integrating'):'not integrated',verification:e.finalised?'unverified':'pending'}))
]);
export interface DeliveryAssessment extends NamedAssessment<Outcome> {
    readonly batch:VerificationBatch|undefined;
    readonly checkedAt:string|undefined;
}
export type DeliveryAssessments=ReadonlyMap<string,DeliveryAssessment>;

export function assessDelivery(d:Record<string,unknown>,live:boolean,timedOut=false,session?:string,
                               git?:Evidence['git'],ignored=false):DeliveryAssessment{
    const batch=readVerificationBatch(d.batch),checkedAt=completedDeliveryCheck(d);
    const checked=batch?.revision??(sha(d.revision)?d.revision:undefined);
    const validBatch=d.batch===undefined||!!batch?.members.some(m=>m.revision===d.revision&&m.session===session);
    const assessed=receiptAssessment({delivery:d,live,timedOut,finalised:!live&&!timedOut,ignored,checkedAt,checked,validBatch,git});
    // The last rule is unconditional.
    return {...assessed!,batch,checkedAt};
}
export function assessDeliveryRecords(records:readonly DeliveryHistoryRecord[]):DeliveryAssessments{
    return new Map(records.flatMap(r=>{
        const d=recordedDelivery(r);
        const git=isDocumentObject(r.completionMetadata)?r.completionMetadata.git:undefined;
        return d?[[r.session,assessDelivery(d,!r.completed,!!r.timedOut,r.session,isGitSnapshot(git)?git:undefined,d.ignoredPresent===true&&r.succeeded===true)] as const]:[];
    }));
}
