import {isDocumentObject} from '@laoban/config-discovery';
import {positive} from './delivery/validation';
import type {TaskPatch} from './task-activity';

export interface PatchIds {
    version:1;
    next:number;
    numbers:Readonly<Record<string,number>>;
}

export function parsePatchIds(raw:unknown):PatchIds|undefined{
    if(raw===undefined)return undefined;
    if(!isDocumentObject(raw)||raw.version!==1||!positive(raw.next)||!isDocumentObject(raw.numbers))
        throw Error('Invalid patch identity registry; restore it before receiving deliveries');
    const next=raw.next,numbers=new Map<string,number>(),used=new Set<number>();
    for(const [key,n] of Object.entries(raw.numbers)){
        if(!key||!positive(n)||n>=next||used.has(n))throw Error('Invalid patch identity registry; restore it before receiving deliveries');
        numbers.set(key,n);used.add(n);
    }
    return {version:1,next,numbers:Object.fromEntries(numbers)};
}

/** Seed legacy numbers exactly as displayed before allocating anything new.
 * The caller serialises read/allocate/write with the delivery transaction lock. */
export function allocatePatchId(saved:PatchIds|undefined,history:readonly TaskPatch[],sessionCount:number,key:string){
    const numbers=new Map(Object.entries(saved?.numbers??{}));
    let next=saved?.next??Math.max(1,sessionCount);
    for(const row of history){
        if(!numbers.has(row.key)){
            numbers.set(row.key,row.number);
            next=Math.max(next,row.number+1);
        }
    }
    let number=numbers.get(key);
    if(number===undefined){number=next;numbers.set(key,number);next++;}
    if(!positive(next))throw Error('Patch identity registry exhausted');
    return {number,registry:parsePatchIds({version:1,next,numbers:Object.fromEntries(numbers)})!};
}
