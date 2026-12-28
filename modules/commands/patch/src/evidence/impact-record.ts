import {isDocumentObject} from '@laoban/config-discovery';
import {linkKinds} from '@laoban/module-discovery';
import type {Evidence} from '@laoban/module-discovery';
import type {SessionHistoryRecord} from '@laoban/session';
import {sha} from '../delivery/validation';
import type {IntegrationFact} from './contract';

const missing=<T>(reason:string):Evidence<T>=>({kind:'missing',reasons:[reason]});
const texts=(x:unknown):x is string[]=>Array.isArray(x)&&x.every(v=>typeof v==='string');
function readEvidence<T>(raw:unknown,validate:(v:unknown)=>v is T):Evidence<T>{
    if(isDocumentObject(raw)){
        if(raw.kind==='known'&&validate(raw.value))return {kind:'known',value:raw.value};
        if(raw.kind==='missing'&&texts(raw.reasons)&&raw.reasons.length)return {kind:'missing',reasons:raw.reasons};
    }
    return missing('Missing or invalid recorded impact evidence');
}
function graph(v:unknown):v is object{
    if(!isDocumentObject(v)||!Array.isArray(v.modules)||!Array.isArray(v.edges))return false;
    if(!v.modules.every(m=>isDocumentObject(m)&&typeof m.name==='string'&&typeof m.file==='string'))return false;
    const names=new Set(v.modules.flatMap(m=>isDocumentObject(m)&&typeof m.name==='string'?[m.name]:[]));
    return names.size===v.modules.length&&v.edges.every(e=>isDocumentObject(e)&&typeof e.from==='string'&&typeof e.to==='string'&&
        names.has(e.from)&&names.has(e.to)&&Array.isArray(e.kinds)&&e.kinds.every(k=>linkKinds.some(kind=>kind===k)));
}
const matches=(raw:unknown,revision:string|null)=>isDocumentObject(raw)&&raw.kind==='revision'&&sha(raw.sha)&&raw.sha===revision;
const hasImpact=(v:unknown):v is {affected:readonly string[];changed?:unknown;fullValidation?:unknown}=>isDocumentObject(v)&&texts(v.affected);

/** Legacy receipts contained two validated graphs. Check them before
 * discarding them: malformed/missing historical evidence must stay unknown.
 * An explicit version distinguishes compact receipts from incomplete legacy ones. */
export function compactRecordedImpact(raw:unknown):unknown{
    if(!isDocumentObject(raw)||raw.version!==undefined||!('before' in raw||'after' in raw||'beforeGraph' in raw||'afterGraph' in raw))return raw;
    const paths=readEvidence(raw.paths,texts),impact=readEvidence(raw.impact,hasImpact);
    const complete=readEvidence(raw.beforeGraph,graph).kind==='known'&&readEvidence(raw.afterGraph,graph).kind==='known'&&paths.kind==='known';
    return {version:2,before:raw.before,after:raw.after,paths,
        impact:complete||impact.kind==='missing'?impact:missing('Incomplete recorded module impact')};
}

/** Project only the delivery-owned evidence; other session metadata and
 * authoritative documents remain untouched. Also compacts existing snapshots. */
export function compactDeliveryHistoryRecord(row:SessionHistoryRecord):SessionHistoryRecord{
    const metadata=row.completionMetadata;
    if(!isDocumentObject(metadata)||!isDocumentObject(metadata.delivery))return row;
    const raw=metadata.delivery.impact,impact=compactRecordedImpact(raw);
    return impact===raw?row:{...row,completionMetadata:{...metadata,delivery:{...metadata.delivery,impact}}};
}

export function readIntegrationImpact(raw:unknown,parent:string|null,revision:string):Pick<IntegrationFact,'affected'|'paths'|'changed'|'fullValidation'>{
    const compact=compactRecordedImpact(raw);
    if(!isDocumentObject(compact)||compact.version!==2||!matches(compact.before,parent)||!matches(compact.after,revision)){
        const unavailable=missing<never>('No impact evidence for the exact integrated revision and parent');
        return {paths:unavailable,affected:unavailable};
    }
    const paths=readEvidence(compact.paths,texts),impact=readEvidence(compact.impact,hasImpact);
    const affected=paths.kind==='known'&&impact.kind==='known'
        ?{kind:'known' as const,value:impact.value.affected}
        :missing<readonly string[]>('Incomplete recorded module impact');
    return {paths,affected,...(affected.kind==='known'&&impact.kind==='known'?{
        ...(impact.value.changed===null||texts(impact.value.changed)?{changed:impact.value.changed}:{}),
        ...(typeof impact.value.fullValidation==='boolean'?{fullValidation:impact.value.fullValidation}:{})
    }:{})};
}
