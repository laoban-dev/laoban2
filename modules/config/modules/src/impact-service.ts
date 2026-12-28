import type {PathOperations} from '@laoban/config-discovery';
import {isErrors,makeErrorFromException,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {buildModuleGraph} from './module-graph';
import type {OwnedModule} from './module-graph';
import {moduleImpact} from './impact';
import {noProfiling,systemClock,withProfiling,withSyncProfiling} from '@laoban/observability';
import type {ExecutionContext} from '@laoban/observability';

export type ProjectSnapshot={readonly kind:'revision';readonly sha:string}|{readonly kind:'working-tree'};
export type Evidence<T>={readonly kind:'known';readonly value:T}|{readonly kind:'missing';readonly reasons:readonly string[]};
/** Versioned receipt of the calculation; graphs are intermediate data. */
export interface ImpactComparison {
    readonly version:2;
    readonly before:ProjectSnapshot;
    readonly after:ProjectSnapshot;
    readonly paths:Evidence<readonly string[]>;
    readonly impact:Evidence<{readonly changed:readonly string[]|null;readonly affected:readonly string[];readonly fullValidation:boolean}>;
}
export type ImpactObservation=Pick<ExecutionContext,'clock'|'profiling'>;
export interface ImpactSource {
    readonly modules:(root:string,snapshot:ProjectSnapshot,observation?:ImpactObservation)=>Promise<ErrorsOr<readonly OwnedModule[]>>;
    readonly paths:(root:string,before:ProjectSnapshot,after:ProjectSnapshot)=>Promise<ErrorsOr<readonly string[]>>;
}
export type ImpactService=(root:string,before:ProjectSnapshot,after:ProjectSnapshot,observation?:ImpactObservation)=>Promise<ImpactComparison>;
export const revisionSnapshot=(sha:string):ProjectSnapshot=>({kind:'revision',sha});
const sorted=(names:Iterable<string>)=>[...new Set(names)].sort();
export const asEvidence=<T>(result:ErrorsOr<T>):Evidence<T>=>isErrors(result)?{kind:'missing',reasons:result.errors}:{kind:'known',value:result.value};

/** Compare explicit snapshots, not a make selection. Use the existing owner
 * attribution and downstream traversal on both graphs. Peer relationships
 * are relevant to candidate attribution even though make does not use them. */
export function compareImpact(paths:PathOperations,root:string,before:ProjectSnapshot,after:ProjectSnapshot,
    previous:ErrorsOr<readonly OwnedModule[]>,next:ErrorsOr<readonly OwnedModule[]>,changes:ErrorsOr<readonly string[]>,observation?:ImpactObservation):ImpactComparison{
    const clock=observation?.clock??systemClock,profile=observation?.profiling('impact')??noProfiling;
    const graph=withSyncProfiling(clock,profile,'impact.graph.construct',buildModuleGraph);
    const beforeGraph=isErrors(previous)?previous:graph(paths,previous.value);
    const afterGraph=isErrors(next)?next:graph(paths,next.value);
    const changedPaths=asEvidence(mapErrorsOr(changes,sorted));
    const base={version:2 as const,before,after,paths:changedPaths};
    const unknown=[asEvidence(beforeGraph),asEvidence(afterGraph),changedPaths].flatMap(e=>e.kind==='missing'?e.reasons:[]);
    if(isErrors(previous)||isErrors(next)||isErrors(beforeGraph)||isErrors(afterGraph)||isErrors(changes)||unknown.length)
        return {...base,impact:{kind:'missing',reasons:unknown}};
    const changeSet={kind:'paths' as const,baseline:after.kind==='working-tree'||before.kind==='working-tree'?'working-tree' as const:'last-commit' as const,paths:sorted(changes.value)};
    const ripple=withSyncProfiling(clock,profile,'impact.graph.ripple',moduleImpact);
    const oldImpact=ripple(paths,root,previous.value,changeSet,true,beforeGraph.value);
    const newImpact=ripple(paths,root,next.value,changeSet,true,afterGraph.value);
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
    return async(root,before,after,observation)=>{
        const clock=observation?.clock??systemClock,profile=observation?.profiling('impact')??noProfiling;
        const measured=<T>(name:string,work:()=>Promise<T>)=>withProfiling(clock,profile,'impact.'+name,work)();
        return measured('total',async()=>{
            const [previous,next,changes]=await measured('acquire',()=>Promise.all([
                measured('acquire.before',()=>acquire('Acquire before module graph',()=>source.modules(root,before,observation))),
                measured('acquire.after',()=>acquire('Acquire after module graph',()=>source.modules(root,after,observation))),
                measured('acquire.paths',()=>acquire('Acquire changed paths',()=>source.paths(root,before,after)))
            ]));
            return withSyncProfiling(clock,profile,'impact.compare',compareImpact)(paths,root,before,after,previous,next,changes,observation);
        });
    };
}
export const missingImpact=(before:ProjectSnapshot,after:ProjectSnapshot,reason:string):ImpactComparison=>{
    const missing={kind:'missing' as const,reasons:[reason]};
    return {version:2,before,after,paths:missing,impact:missing};
};
