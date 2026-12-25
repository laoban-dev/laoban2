import {graphKeyTypeclass} from '@laoban/graph';
import type {LabelledGraph} from '@laoban/graph';
import type {ErrorsOr} from '@laoban/errors';
import {errors,value} from '@laoban/errors';
import {topologicalSort} from './topological.sort';

export interface WeightedCriticalPath<K>{
    readonly path:readonly K[];
    readonly duration:bigint;
}

/** Longest prerequisite-first path in a DAG with nonnegative integer weights.
 * O(vertices + edges) dynamic programming after sorting; no enumerating paths.
 * Exact integers avoid losing nanoseconds in cumulative durations. Ties use
 * lexically first predecessor and terminal, independent of insertion order.
 * Missing weights are an error; deciding how to handle unknown data is the caller's job. */
export function weightedCriticalPath<K extends string,N,E>(graph:LabelledGraph<K,N,E>,weights:ReadonlyMap<K,bigint>):ErrorsOr<WeightedCriticalPath<K>>{
    const problems:string[]=[];
    for(const key of graph.nodes.keys()){
        const weight=weights.get(key);
        if(typeof weight!=='bigint'||weight<0n)problems.push('Expected a nonnegative integer weight for '+JSON.stringify(key));
    }
    if(problems.length)return errors(...problems);
    const sorted=topologicalSort(graphKeyTypeclass(graph),[...graph.nodes.keys()]);
    if('errors' in sorted)return sorted;
    const totals=new Map<K,bigint>(),previous=new Map<K,K>();
    for(const generation of sorted.value)for(const key of generation){
        let best:K|undefined;
        for(const dep of graph.outgoing.get(key)!.keys()){
            if(best===undefined||totals.get(dep)!>totals.get(best)!||
                totals.get(dep)===totals.get(best)&&dep<best)best=dep;
        }
        if(best!==undefined)previous.set(key,best);
        totals.set(key,weights.get(key)!+(best===undefined?0n:totals.get(best)!));
    }
    let terminal:K|undefined;
    for(const key of graph.nodes.keys())if(graph.incoming.get(key)!.size===0&&
        (terminal===undefined||totals.get(key)!>totals.get(terminal)!||
            totals.get(key)===totals.get(terminal)&&key<terminal))terminal=key;
    const path:K[]=[];
    for(let key=terminal;key!==undefined;key=previous.get(key))path.push(key);
    return value({path:path.reverse(),duration:terminal===undefined?0n:totals.get(terminal)!});
}
