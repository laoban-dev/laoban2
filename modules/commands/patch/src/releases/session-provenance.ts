import type {DeliveryHistoryRecord} from '../index';
import {recordedDelivery} from '../delivery/assessment';
import type {deliveryCommitDetails} from '../delivery/commit-trailers';
import {parseManifest,logicalKey} from '../delivery/manifest';
import {nonblank,positive,sha} from '../delivery/validation';

type Delivery=NonNullable<ReturnType<typeof deliveryCommitDetails>>;
interface RecordedProvenance {
    readonly session:string;readonly revision:string;
    readonly patchNumber?:number;readonly filename?:string;
    readonly key?:string;readonly attempt?:number;
}
export interface SessionProvenance {
    readonly patchNumber?:number;readonly filename?:string;
    readonly sessions:readonly string[];
}

function recordedIntegration(row:DeliveryHistoryRecord):RecordedProvenance|undefined{
    const d=recordedDelivery(row);
    // Verification, ignored deliveries and applicability failures do not
    // establish the original ZIP. Never substitute the checked/batch revision.
    if(!/-patch-(receive|commit)$/.test(row.session)||!d||d.ignoredPresent===true||d.patchCheck!==true||!sha(d.revision)||
        row.completed===null&&!row.liveDelivery)return;
    const filename=nonblank(d.filename)&&!/[\\/]/.test(d.filename)?d.filename:undefined;
    const patchNumber=positive(d.patchNumber)?d.patchNumber:undefined;
    if(filename===undefined&&patchNumber===undefined)return;
    try{
        const manifest=d.manifest===undefined?undefined:parseManifest(d.manifest);
        const key=manifest?logicalKey(manifest):typeof d.patchKey==='string'?d.patchKey:undefined;
        return {session:row.session,revision:d.revision,...(key===undefined?{}:{key}),
            ...(manifest?{attempt:manifest.change.attempt}:{}),...(patchNumber===undefined?{}:{patchNumber}),...(filename===undefined?{}:{filename})};
    }catch{return undefined;}
}

const agrees=<T>(a:T|undefined,b:T|undefined)=>a===undefined||b===undefined||a===b;
const unique=<T>(values:readonly (T|undefined)[]):T|undefined=>{
    const distinct=new Set(values.filter((v):v is T=>v!==undefined));
    return distinct.size===1?[...distinct][0]:undefined;
};

/** Separate session provenance from immutable Git trailers. Use only exact
 * commit observations and explicit values, not taskPatches' fallback numbers.
 * If multiple retained observations disagree, leave the affected field unknown. */
export function sessionProvenance(records:readonly DeliveryHistoryRecord[]){
    const byRevision=new Map<string,RecordedProvenance[]>();
    for(const row of records){
        const observation=recordedIntegration(row);
        if(observation)byRevision.set(observation.revision,[...(byRevision.get(observation.revision)??[]),observation]);
    }
    return (revision:string,delivery:Delivery|null):SessionProvenance|undefined=>{
        if(!delivery)return;
        const candidates=(byRevision.get(revision)??[]).filter(o=>agrees(o.key,delivery.key)&&agrees(o.attempt,delivery.attempt)&&
            agrees(o.patchNumber,delivery.patchNumber)&&agrees(o.filename,delivery.filename));
        const patchNumber=delivery.patchNumber===undefined?unique(candidates.map(c=>c.patchNumber)):undefined;
        const filename=delivery.filename===undefined?unique(candidates.map(c=>c.filename)):undefined;
        if(patchNumber===undefined&&filename===undefined)return;
        const sessions=[...new Set(candidates.filter(c=>patchNumber!==undefined&&c.patchNumber===patchNumber||filename!==undefined&&c.filename===filename)
            .map(c=>c.session))].sort();
        return {...(patchNumber===undefined?{}:{patchNumber}),...(filename===undefined?{}:{filename}),sessions};
    };
}
