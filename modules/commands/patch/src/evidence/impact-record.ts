import {isDocumentObject} from '@laoban/config-discovery';
import {linkKinds} from '@laoban/module-discovery';
import type {Evidence,SnapshotGraph} from '@laoban/module-discovery';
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
function graph(v:unknown):v is SnapshotGraph{
    if(!isDocumentObject(v)||!Array.isArray(v.modules)||!Array.isArray(v.edges))return false;
    if(!v.modules.every(m=>isDocumentObject(m)&&typeof m.name==='string'&&typeof m.file==='string'))return false;
    const names=new Set(v.modules.flatMap(m=>isDocumentObject(m)&&typeof m.name==='string'?[m.name]:[]));
    return names.size===v.modules.length&&v.edges.every(e=>isDocumentObject(e)&&typeof e.from==='string'&&typeof e.to==='string'&&
        names.has(e.from)&&names.has(e.to)&&Array.isArray(e.kinds)&&e.kinds.every(k=>linkKinds.some(kind=>kind===k)));
}
const matches=(raw:unknown,revision:string|null)=>isDocumentObject(raw)&&raw.kind==='revision'&&sha(raw.sha)&&raw.sha===revision;
export function readIntegrationImpact(raw:unknown,parent:string|null,revision:string):Pick<IntegrationFact,'beforeGraph'|'afterGraph'|'affected'|'paths'|'changed'|'fullValidation'>{
    if(!isDocumentObject(raw)||!matches(raw.before,parent)||!matches(raw.after,revision)){
        const unavailable=missing<never>('No impact evidence for the exact integrated revision and parent');
        return {beforeGraph:unavailable,afterGraph:unavailable,paths:unavailable,affected:unavailable};
    }
    const beforeGraph=readEvidence(raw.beforeGraph,graph),afterGraph=readEvidence(raw.afterGraph,graph),paths=readEvidence(raw.paths,texts);
    const hasImpact=(v:unknown):v is {affected:readonly string[];changed?:unknown;fullValidation?:unknown}=>isDocumentObject(v)&&texts(v.affected);
    const impact=readEvidence(raw.impact,hasImpact);
    const affected=beforeGraph.kind==='known'&&afterGraph.kind==='known'&&paths.kind==='known'&&impact.kind==='known'
        ?{kind:'known' as const,value:impact.value.affected}
        :missing<readonly string[]>('Incomplete recorded module impact');
    return {beforeGraph,afterGraph,paths,affected,...(affected.kind==='known'&&impact.kind==='known'?{
        ...(impact.value.changed===null||texts(impact.value.changed)?{changed:impact.value.changed}:{}),
        ...(typeof impact.value.fullValidation==='boolean'?{fullValidation:impact.value.fullValidation}:{})
    }:{})};
}
