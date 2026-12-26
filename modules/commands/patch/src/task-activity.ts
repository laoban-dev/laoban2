import {isDocumentObject} from '@laoban/config-discovery';
import {selectSessionHistory} from '@laoban/session';
import type {ChangeManifest,DeliveryHistoryRecord} from './index';

const str=(x:unknown)=>typeof x==='string'?x:undefined;
const num=(x:unknown)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0?x:undefined;
export interface TaskPatch {
    key:string;number:number;session:string;filename:string;manifest?:ChangeManifest|undefined;
    subject?:string|undefined;revision?:string|undefined;archive?:string|undefined;failureReport?:string|undefined;
    state:string;started:string|null;completed:string|null;
}
export interface ResolutionResult {
    targetSession:string;key:string;number:number;task?:string|undefined;title?:string|undefined;
    filename:string;attempt?:number|undefined;revision?:string|undefined;
    archive?:string|undefined;failureReport?:string|undefined;copied:boolean;
}
export interface ResolutionActivity extends ResolutionResult {session:string;started:string|null;completed:string|null}
export const logicalKey=(m:ChangeManifest)=>m.thread.id+'/'+m.change.id;
export function recordedDelivery(r:DeliveryHistoryRecord):Record<string,unknown>|undefined {
    const d=r.liveDelivery??(isDocumentObject(r.completionMetadata)?r.completionMetadata.delivery:undefined);
    return isDocumentObject(d)?d:undefined;
}
const deliveryState=(d:Record<string,unknown>,live:boolean)=>live?str(d.phase)??'integrating':
    d.patchCheck===false?'rebase required':d.headMoved===true?'check inconclusive':
    d.check===true?'verified':d.check===false?'check failed':d.patchCheck===true?'check pending':'not integrated';

/** Numbers belong to a logical change, not an attempt or a filename. Legacy
 * sessions use their first recorded sequence if available; allocation consumes
 * existing numbers before new ones. New receives persist the chosen number in
 * their ordinary delivery evidence under the existing transaction lock. */
export function taskPatches(records:readonly DeliveryHistoryRecord[],parse:(raw:unknown)=>ChangeManifest,project:string):TaskPatch[]{
    const oldest=selectSessionHistory(records,()=>true,null).reverse();
    const entries=oldest.flatMap(r=>{
        const d=recordedDelivery(r);if(!d||typeof d.filename!=='string')return [];
        let manifest:ChangeManifest|undefined;
        try{manifest=parse(d.manifest);}catch{/* older session or recovery */}
        if(manifest&&manifest.project!==project)return [];
        return [{r,d,manifest}];
    });
    const revisions=new Map(entries.flatMap(e=>e.manifest&&str(e.d.revision)?[[str(e.d.revision)!,logicalKey(e.manifest)] as const]:[]));
    const keyed=entries.map(e=>({...e,key:e.manifest?logicalKey(e.manifest):revisions.get(str(e.d.revision)??'')??'session:'+e.r.session}));
    const numbers=new Map<string,number>(),used=new Set<number>();
    for(const e of keyed){const n=num(e.d.patchNumber);if(n&&!numbers.has(e.key)&&!used.has(n)){numbers.set(e.key,n);used.add(n);}}
    for(const e of keyed)if(!numbers.has(e.key)){
        let n=num(Number(/^\d{4}-\d{2}-\d{2}-(\d+)-/.exec(e.r.session)?.[1]))??1;
        while(used.has(n))n++;
        numbers.set(e.key,n);used.add(n);
    }
    return keyed.map(({r,d,manifest,key})=>({key,number:numbers.get(key)!,session:r.session,filename:d.filename as string,manifest,
        subject:str(d.subject),revision:str(d.revision),archive:str(d.archive),failureReport:str(d.failureReport),
        state:deliveryState(d,!!r.liveDelivery),started:r.started,completed:r.completed})).reverse();
}
export function resolutionActivities(records:readonly DeliveryHistoryRecord[]):ResolutionActivity[]{
    return selectSessionHistory(records,()=>true,null).flatMap(r=>{
        const d=isDocumentObject(r.completionMetadata)?r.completionMetadata.resolution:undefined;
        if(!isDocumentObject(d)||typeof d.targetSession!=='string'||typeof d.key!=='string'||!num(d.number)||typeof d.filename!=='string')return [];
        return [{session:r.session,started:r.started,completed:r.completed,targetSession:d.targetSession,key:d.key,number:num(d.number)!,
            filename:d.filename,task:str(d.task),title:str(d.title),attempt:num(d.attempt),revision:str(d.revision),
            archive:str(d.archive),failureReport:str(d.failureReport),copied:d.copied===true&&r.succeeded===true}];
    });
}
