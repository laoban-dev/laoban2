import type {PathOperations} from '@laoban/config-discovery';
import {isErrors,makeErrorFromException,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {graphEdges} from '@laoban/graph';
import {buildModuleGraph} from './module-graph';
import type {OwnedModule} from './module-graph';
import {moduleImpact} from './impact';
import {compareText} from './discovery';
import type {LinkKind} from './dependencies';

export type ProjectSnapshot={readonly kind:'revision';readonly sha:string}|{readonly kind:'working-tree'};
export type Evidence<T>={readonly kind:'known';readonly value:T}|{readonly kind:'missing';readonly reasons:readonly string[]};
export interface SnapshotGraph {
    readonly modules:readonly {readonly name:string;readonly file:string}[];
    readonly edges:readonly {readonly from:string;readonly to:string;readonly kinds:readonly LinkKind[]}[];
}
export interface ImpactComparison {
    readonly before:ProjectSnapshot;
    readonly after:ProjectSnapshot;
    readonly beforeGraph:Evidence<SnapshotGraph>;
    readonly afterGraph:Evidence<SnapshotGraph>;
    readonly paths:Evidence<readonly string[]>;
    readonly impact:Evidence<{readonly changed:readonly string[]|null;readonly affected:readonly string[];readonly fullValidation:boolean}>;
}
export interface ImpactSource {
    readonly modules:(root:string,snapshot:ProjectSnapshot)=>Promise<ErrorsOr<readonly OwnedModule[]>>;
    readonly paths:(root:string,before:ProjectSnapshot,after:ProjectSnapshot)=>Promise<ErrorsOr<readonly string[]>>;
}
export type ImpactService=(root:string,before:ProjectSnapshot,after:ProjectSnapshot)=>Promise<ImpactComparison>;
export const revisionSnapshot=(sha:string):ProjectSnapshot=>({kind:'revision',sha});
const sorted=(names:Iterable<string>)=>[...new Set(names)].sort();
export const asEvidence=<T>(result:ErrorsOr<T>):Evidence<T>=>isErrors(result)?{kind:'missing',reasons:result.errors}:{kind:'known',value:result.value};

export function snapshotGraph(paths:PathOperations,members:readonly OwnedModule[]):ErrorsOr<SnapshotGraph>{
    return mapErrorsOr(buildModuleGraph(paths,members),graph=>({
        modules:[...members].map(m=>({name:m.module.name,file:m.module.file})).sort((a,b)=>compareText(a.name,b.name)),
        edges:graphEdges(graph).map(([from,to,kinds])=>({from,to,kinds:[...kinds].sort()}))
            .sort((a,b)=>compareText(a.from,b.from)||compareText(a.to,b.to))
    }));
}

/** Compare explicit snapshots, not a make selection. Use the existing owner
 * attribution and downstream traversal on both graphs. Peer relationships
 * are relevant to candidate attribution even though make does not use them. */
export function compareImpact(paths:PathOperations,root:string,before:ProjectSnapshot,after:ProjectSnapshot,
    previous:ErrorsOr<readonly OwnedModule[]>,next:ErrorsOr<readonly OwnedModule[]>,changes:ErrorsOr<readonly string[]>):ImpactComparison{
    const beforeGraph=asEvidence(isErrors(previous)?previous:snapshotGraph(paths,previous.value));
    const afterGraph=asEvidence(isErrors(next)?next:snapshotGraph(paths,next.value));
    const changedPaths=asEvidence(mapErrorsOr(changes,sorted));
    const base={before,after,beforeGraph,afterGraph,paths:changedPaths};
    const unknown=[beforeGraph,afterGraph,changedPaths].flatMap(e=>e.kind==='missing'?e.reasons:[]);
    if(isErrors(previous)||isErrors(next)||isErrors(changes)||unknown.length)
        return {...base,impact:{kind:'missing',reasons:unknown}};
    const changeSet={kind:'paths' as const,baseline:after.kind==='working-tree'||before.kind==='working-tree'?'working-tree' as const:'last-commit' as const,paths:sorted(changes.value)};
    const oldImpact=moduleImpact(paths,root,previous.value,changeSet,true);
    const newImpact=moduleImpact(paths,root,next.value,changeSet,true);
    if(isErrors(oldImpact)||isErrors(newImpact))return {...base,impact:{kind:'missing',reasons:[...(isErrors(oldImpact)?oldImpact.errors:[]),...(isErrors(newImpact)?newImpact.errors:[])]}};
    const a=oldImpact.value,b=newImpact.value;
    return {...base,impact:{kind:'known',value:{
        changed:a.changed===null||b.changed===null?null:sorted([...a.changed,...b.changed]),
        affected:sorted(a.fullValidation||b.fullValidation?[...previous.value,...next.value].map(m=>m.module.name):[...a.affected,...b.affected]),
        fullValidation:!!(a.fullValidation||b.fullValidation)
    }}};
}
async function acquire<T>(label:string,work:()=>Promise<ErrorsOr<T>>):Promise<ErrorsOr<T>>{
    try{return await work();}catch(e){return makeErrorFromException(label,e);}
}
/** No cache: in particular working-tree observations are always fresh. A
 * caller can persist immutable revision comparisons in its existing session. */
export function createImpactService(paths:PathOperations,source:ImpactSource):ImpactService{
    return async(root,before,after)=>{
        const [previous,next,changes]=await Promise.all([
            acquire('Acquire before module graph',()=>source.modules(root,before)),
            acquire('Acquire after module graph',()=>source.modules(root,after)),
            acquire('Acquire changed paths',()=>source.paths(root,before,after))
        ]);
        return compareImpact(paths,root,before,after,previous,next,changes);
    };
}
export const missingImpact=(before:ProjectSnapshot,after:ProjectSnapshot,reason:string):ImpactComparison=>{
    const missing={kind:'missing' as const,reasons:[reason]};
    return {before,after,beforeGraph:missing,afterGraph:missing,paths:missing,impact:missing};
};
