import {buildGraph} from 'laoban-graph'
import type {GraphEdge, LabelledGraph} from 'laoban-graph'
import type {ErrorsOr} from 'laoban-errors'
import {buildDependencyIndex, findCyclicComponents, sortGenerations} from './topological.sort.js'
import type {Dependencies} from './topological.sort.js'

const compare = (a:string,b:string) => a < b ? -1 : a > b ? 1 : 0
const topology = <K extends string,N,E>(graph: LabelledGraph<K,N,E>): Dependencies<K> =>
    new Map([...graph.outgoing].map(([key,targets]) => [key,new Set(targets.keys())]))

/** All cyclic SCCs, not one representative path or the vertices merely blocked by a cycle.
 * Diagnostics here are complete: the sort error message's 100-group display limit does not apply. */
export function cyclicComponents<K extends string,N,E>(graph: LabelledGraph<K,N,E>): K[][] {
    const dependencies = topology(graph)
    return findCyclicComponents(dependencies,new Set(dependencies.keys()),Infinity).components
        .map(group=>group.sort(compare)).sort((a,b)=>compare(a[0]!,b[0]!))
}

/** Unique reduction of a DAG. Retain payloads and original labels of retained
 * edges. Cyclic graphs are diagnostic data, so warn and return the entire original graph.
 * Port of Haskell's rank/closure approach, reusing the existing generation sorter. */
export function reduceAcyclicGraph<K extends string,N,E>(graph: LabelledGraph<K,N,E>): ErrorsOr<LabelledGraph<K,N,E>> {
    const order = sortGenerations(buildDependencyIndex(topology(graph)))
    if (order.remaining.size) return {value:graph,warnings:['Transitive reduction skipped: graph contains cycles']}
    const keys = order.generations.flatMap(generation=>[...generation].sort(compare))
    const ranks = new Map(keys.map((key,index)=>[key,index]))
    const closures = new Map<K,Set<K>>()
    const edges: GraphEdge<K,E>[] = []
    for (const source of keys) {
        const direct = [...graph.outgoing.get(source)!].sort(([a],[b])=>ranks.get(b)!-ranks.get(a)!)
        const covered = new Set<K>()
        for (const [target,label] of direct) {
            if (covered.has(target)) continue
            edges.push([source,target,label])
            covered.add(target)
            for (const prerequisite of closures.get(target)!) covered.add(prerequisite)
        }
        closures.set(source,covered)
    }
    return buildGraph([...graph.nodes],edges)
}
