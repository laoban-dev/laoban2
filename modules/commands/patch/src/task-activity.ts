import {completedDeliveryCheck} from './attention';
import type {CorrectionAssessment} from './planner/corrections';
import {isDocumentObject} from '@laoban/config-discovery';
import {selectSessionHistory} from '@laoban/session';
import type {DeliveryHistoryRecord} from './index';
import {readVerificationBatch} from './delivery/verification-batch';
import type {VerificationBatch} from './delivery/verification-batch';
import {checkedRevision} from './attention';
import {logicalKey} from './delivery/manifest';
import {id,sha,nonblank} from './delivery/validation';
import type {ChangeManifest,ResolutionReference} from './delivery/manifest';
export {logicalKey} from './delivery/manifest';
export type {ResolutionReference} from './delivery/manifest';

const str=(x:unknown)=>typeof x==='string'?x:undefined;
const num=(x:unknown)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0?x:undefined;
export interface TaskPatch {
    key:string;number:number;session:string;filename:string;manifest?:ChangeManifest|undefined;
    subject?:string|undefined;message?:string|undefined;revision?:string|undefined;archive?:string|undefined;failureReport?:string|undefined;
    batch?:VerificationBatch|undefined;state:string;started:string|null;completed:string|null;
}
export interface ResolutionTarget {
    targetSession:string;key:string;number:number;task?:string|undefined;title?:string|undefined;
    filename:string;attempt?:number|undefined;revision?:string|undefined;
    failureIds?:readonly string[]|undefined;checkedRevision?:string|undefined;
}
export interface ResolutionResult extends ResolutionTarget {
    /** Extra targets of the same clipboard handover, each with its own scope. */
    additionalTargets?:readonly ResolutionTarget[]|undefined;
    archive?:string|undefined;failureReport?:string|undefined;copied:boolean;ignored?:boolean|undefined;
    sourceRevision?:string|undefined;
    noChange?:{requestSession:string;reason:string}|undefined;
}
export interface ResolutionActivity extends ResolutionResult {session:string;started:string|null;completed:string|null}
export function recordedDelivery(r:DeliveryHistoryRecord):Record<string,unknown>|undefined {
    const d=r.liveDelivery??(isDocumentObject(r.completionMetadata)?r.completionMetadata.delivery:undefined);
    return isDocumentObject(d)?d:undefined;
}
const deliveryState=(d:Record<string,unknown>,live:boolean)=>live&&!completedDeliveryCheck(d)?str(d.phase)??'integrating':
    d.patchCheck===false?'rebase required':d.headMoved===true?'check inconclusive':
    d.check===true?'verified':d.check===false?'check failed':d.patchCheck===true?'check pending':'not integrated';

/** Numbers belong to a logical change, not an attempt or a filename. Legacy
 * sessions use their first recorded sequence if available; allocation consumes
 * existing numbers before new ones. The optional reserved assignments are a
 * compatibility input during migration of the old registry. */
export function taskPatches(records:readonly DeliveryHistoryRecord[],parse:(raw:unknown)=>ChangeManifest,project:string,reserved:Readonly<Record<string,number>>={}):TaskPatch[]{
    const oldest=selectSessionHistory(records,()=>true,null).reverse();
    const entries=oldest.flatMap(r=>{
        const d=recordedDelivery(r);if(!d||typeof d.filename!=='string')return [];
        let manifest:ChangeManifest|undefined;
        try{manifest=parse(d.manifest);}catch{/* older session or recovery */}
        if(manifest&&manifest.project!==project)return [];
        return [{r,d,manifest}];
    });
    const revisions=new Map(entries.flatMap(e=>e.manifest&&str(e.d.revision)?[[str(e.d.revision)!,logicalKey(e.manifest)] as const]:[]));
    const keyed=entries.map(e=>{
        const key=str(e.d.patchKey),parts=key?.split('/');
        return {...e,key:e.manifest?logicalKey(e.manifest):revisions.get(str(e.d.revision)??'')??
            (parts?.length===2&&parts.every(id)?key!:'session:'+e.r.session)};
    });
    const numbers=new Map(Object.entries(reserved)),used=new Set(numbers.values());
    for(const e of keyed){const n=num(e.d.patchNumber);if(n&&!numbers.has(e.key)&&!used.has(n)){numbers.set(e.key,n);used.add(n);}}
    for(const e of keyed)if(!numbers.has(e.key)){
        let n=num(Number(/^\d{4}-\d{2}-\d{2}-(\d+)-/.exec(e.r.session)?.[1]))??1;
        while(used.has(n))n++;
        numbers.set(e.key,n);used.add(n);
    }
    return keyed.map(({r,d,manifest,key})=>({key,number:numbers.get(key)!,session:r.session,filename:d.filename as string,manifest,
        subject:str(d.subject),message:str(d.message),revision:str(d.revision),archive:str(d.archive),failureReport:str(d.failureReport),
        batch:readVerificationBatch(d.batch),state:r.timedOut&&!completedDeliveryCheck(d)?'timed-out':d.ignoredPresent===true&&r.succeeded===true?'ignored — present':deliveryState(d,!!r.liveDelivery),started:r.started,completed:r.completed})).reverse();
}
function readResolutionTarget(d:unknown):ResolutionTarget|undefined{
    if(!isDocumentObject(d)||typeof d.targetSession!=='string'||typeof d.key!=='string'||!num(d.number)||typeof d.filename!=='string')return;
    return {targetSession:d.targetSession,key:d.key,number:num(d.number)!,filename:d.filename,task:str(d.task),title:str(d.title),
        attempt:num(d.attempt),revision:str(d.revision),checkedRevision:sha(d.checkedRevision)?d.checkedRevision:undefined,
        failureIds:Array.isArray(d.failureIds)&&d.failureIds.every((x:unknown):x is string=>typeof x==='string')?d.failureIds:undefined};
}
export function resolutionActivities(records:readonly DeliveryHistoryRecord[]):ResolutionActivity[]{
    return selectSessionHistory(records,()=>true,null).flatMap(r=>{
        const d=isDocumentObject(r.completionMetadata)?r.completionMetadata.resolution:undefined;
        const primary=readResolutionTarget(d);
        if(!primary||!isDocumentObject(d))return [];
        const extra=Array.isArray(d.additionalTargets)?d.additionalTargets.map(readResolutionTarget):[];
        const targets=[primary,...extra.filter((t):t is ResolutionTarget=>!!t&&!!primary.task&&!!primary.failureIds?.length&&t.task===primary.task&&t.key.startsWith(primary.task+'/')&&
            t.targetSession===primary.targetSession&&!!t.checkedRevision&&t.checkedRevision===primary.checkedRevision&&!!t.failureIds?.length)];
        const seen=new Set<string>();
        return targets.flatMap(t=>{
            const identity=JSON.stringify([t.targetSession,t.key,t.number]);
            if(seen.has(identity))return [];
            seen.add(identity);
            return [{...t,session:r.session,started:r.started,completed:r.completed,
                archive:str(d.archive),failureReport:str(d.failureReport),copied:d.copied===true&&r.succeeded===true,ignored:d.ignored===true&&r.succeeded===true,
                sourceRevision:sha(d.sourceRevision)?d.sourceRevision:undefined,
                noChange:r.succeeded===true&&isDocumentObject(d.noChange)&&nonblank(d.noChange.requestSession)&&nonblank(d.noChange.reason)?
                    {requestSession:d.noChange.requestSession,reason:d.noChange.reason}:undefined}];
        });
    });
}

interface ResponseDelivery {
    manifest:ChangeManifest;filename:string;state:string;batch?:VerificationBatch|undefined;number?:number|undefined;session?:string|undefined;revision?:string|undefined;
}
export interface ResolutionLink {target:ResolutionReference;response:ResponseDelivery;state:string;proof?:{session:string;revision:string}}

/** Correlate evidence, never merely the patch number. A declaration is only
 * a response until its integrated revision has definitive successful evidence. */
export async function resolutionLinks(history:readonly TaskPatch[],requests:readonly ResolutionActivity[],
    incoming:readonly ResponseDelivery[],evidence:readonly import('./attention').Verification[],
    reachable:(revision:string)=>Promise<boolean>,corrections?:readonly CorrectionAssessment[]):Promise<ResolutionLink[]>{
    const recorded=history.flatMap(p=>p.manifest&&p.state!=='ignored — present'?[{...p,manifest:p.manifest}]:[]);
    const sources=[...incoming.filter(p=>!recorded.some(r=>r.manifest&&logicalKey(r.manifest)===logicalKey(p.manifest)&&r.manifest.change.attempt===p.manifest.change.attempt)),...recorded];
    const links:ResolutionLink[]=[];
    const reach=new Map<string,Promise<boolean>>();
    for(const response of sources){
        for(const target of response.manifest.resolves??[]){
            // A modern assessment owns the proof. Legacy links (including
            // rebases) still use the recorded verification fallback.
            const assessment=corrections?.find(c=>c.target.session===target.session&&c.target.key===target.key&&
                c.target.number===target.number&&c.response.session===response.session);
            if(assessment?.proof){links.push({target,response,state:'verified',proof:assessment.proof});continue;}
            const original=history.find(r=>r.session===target.session&&r.key===target.key&&r.number===target.number&&
                ['rebase required','check failed','check inconclusive'].includes(r.state));
            const request=requests.find(r=>r.copied&&!r.ignored&&r.targetSession===target.session&&r.key===target.key&&r.number===target.number);
            // No forward/self references. For standalone check failures the
            // original request supplies the exact session identity.
            const responseRow=history.find(r=>r.session===response.session);
            const originalStart=original?.started??request?.started;
            const before=target.session!==response.session&&(!responseRow?.started||!originalStart||originalStart<=responseRow.started);
            const known=before&&!!(original||request);
            let state='received — '+response.state;
            if(!known)state='unmatched reference';
            else if(response.revision){
                const definitive=evidence.find(e=>checkedRevision(e)===(response.batch?.revision??response.revision)&&(e.state==='passed'||e.state==='failed'));
                if(definitive?.state==='passed'){
                    const checked=checkedRevision(definitive);
                    let valid=reach.get(checked);
                    if(!valid){valid=reachable(checked);reach.set(checked,valid);}
                    state=await valid?(assessment||corrections!==undefined&&request?.failureIds?.length?'received — verification inconclusive':'verified'):'revision not reachable';
                }else if(definitive?.state==='failed')state='received — check failed';
                else if(response.state==='verified')state='received — verification inconclusive';
            }
            links.push({target,response,state});
        }
    }
    return links;
}
export const resolutionSummary=(links:readonly ResolutionLink[])=>links.map(l=>
    (l.response.number?'#'+l.response.number:l.response.filename)+' '+l.state).join('; ');
