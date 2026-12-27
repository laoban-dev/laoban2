import {isDocumentObject} from '@laoban/config-discovery';
import {positive} from './delivery/validation';
import type {TaskPatch} from './task-activity';

export interface PatchIds {version:1;next:number}
export interface LegacyPatchIds extends PatchIds {numbers:Readonly<Record<string,number>>}

export function parsePatchIds(raw:unknown):(PatchIds|LegacyPatchIds)|undefined{
    if(raw===undefined)return undefined;
    const invalid=()=>Error('Invalid patch identity registry; restore it before receiving deliveries');
    if(!isDocumentObject(raw)||raw.version!==1||!positive(raw.next))throw invalid();
    const next=raw.next;
    if(!Object.hasOwn(raw,'numbers'))return {version:1,next};
    if(!isDocumentObject(raw.numbers))throw invalid();
    const numbers=new Map<string,number>(),used=new Set<number>();
    for(const [key,n] of Object.entries(raw.numbers)){
        if(!key||!positive(n)||n>=next||used.has(n))throw invalid();
        numbers.set(key,n);used.add(n);
    }
    return {version:1,next,numbers:Object.fromEntries(numbers)};
}
export const legacyNumbers=(counter:PatchIds|LegacyPatchIds|undefined)=>counter&&'numbers' in counter?counter.numbers:undefined;

/** The caller holds the existing delivery transaction lock. Only the high
 * water mark survives history deletion; assignments belong to sessions. */
export const nextPatchId=(saved:PatchIds|undefined,history:readonly TaskPatch[],sessionCount:number)=>
    history.reduce((n,p)=>Math.max(n,p.number+1),saved?.next??Math.max(1,sessionCount));
export function allocatePatchId(saved:PatchIds|undefined,history:readonly TaskPatch[],sessionCount:number,key:string){
    let next=nextPatchId(saved,history,sessionCount);
    const previous=history.find(p=>p.key===key)?.number;
    const number=previous??next++;
    if(!positive(next))throw Error('Patch identity registry exhausted');
    return {number,counter:{version:1,next} as const};
}
