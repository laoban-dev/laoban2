import type {ErrorsOr} from 'laoban-errors'
import {upstreamDependencyClosure} from './dependency.closure.js'
import type {NamedGraphTC} from './graphs.js'

export type Adjacency<K extends string, E> = ReadonlyMap<K, ReadonlyMap<K, E>>
export type GraphEdge<K extends string, E> = readonly [source: K, target: K, label: E]
const validated = Symbol('validated labelled graph')

/** Finite labelled dependency graph; A -> B means A depends on B.
 * Both indexes include every vertex, even isolated ones. Treat the maps and
 * payloads as read-only. Construction is through the validated builders. */
export interface LabelledGraph<K extends string, N, E> {
    readonly [validated]: true
    readonly nodes: ReadonlyMap<K, N>
    readonly outgoing: Adjacency<K, E>
    readonly incoming: Adjacency<K, E>
}
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const sorted = <K extends string, V>(map: ReadonlyMap<K, V>): Map<K, V> =>
    new Map([...map].sort(([a], [b]) => compare(a,b)))

export function buildGraph<K extends string, N, E>(
    vertices: readonly (readonly [K, N])[], edges: readonly GraphEdge<K, E>[]
): ErrorsOr<LabelledGraph<K,N,E>> {
    return constructGraph(vertices, edges)
}

export function buildGraphWith<K extends string, N, E>(
    combine: (previous: E, next: E) => E, vertices: readonly (readonly [K, N])[], edges: readonly GraphEdge<K, E>[]
): ErrorsOr<LabelledGraph<K,N,E>> {
    return constructGraph(vertices, edges, combine)
}

function constructGraph<K extends string, N, E>(
    vertices: readonly (readonly [K, N])[], edges: readonly GraphEdge<K, E>[], combine?: (previous: E, next: E) => E
): ErrorsOr<LabelledGraph<K,N,E>> {
    const nodes = new Map<K,N>()
    const duplicates = new Set<K>()
    const pairs = new Map<K,Map<K,E[]>>()
    for (const [key,node] of vertices) {
        if (nodes.has(key)) duplicates.add(key)
        else nodes.set(key,node)
    }
    for (const [source,target,label] of edges) {
        let targets = pairs.get(source)
        if (!targets) { targets = new Map(); pairs.set(source,targets) }
        const labels = targets.get(target)
        if (labels) labels.push(label); else targets.set(target,[label])
    }
    const errors = [...duplicates].sort(compare).map(key => 'Duplicate vertex: ' + JSON.stringify(key))
    for (const [source,targets] of sorted(pairs)) for (const [target,labels] of sorted(targets)) {
        const pair = JSON.stringify([source,target])
        if (!combine && labels.length > 1) errors.push('Duplicate edge: ' + pair)
        if (!nodes.has(source)) errors.push('Missing source vertex ' + JSON.stringify(source) + ' for edge ' + pair)
        if (!nodes.has(target)) errors.push('Missing target vertex ' + JSON.stringify(target) + ' for edge ' + pair)
    }
    if (errors.length) return {errors}
    const outgoing = new Map<K,Map<K,E>>(), incoming = new Map<K,Map<K,E>>()
    for (const key of [...nodes.keys()].sort(compare)) {
        outgoing.set(key,new Map()); incoming.set(key,new Map())
    }
    for (const [source,targets] of sorted(pairs)) for (const [target,labels] of sorted(targets)) {
        let label: E = labels[0] as E
        if (combine) for (let i=1;i<labels.length;i++) label = combine(label,labels[i]!)
        outgoing.get(source)!.set(target,label)
        incoming.get(target)!.set(source,label)
    }
    return {value: {[validated]:true,nodes:sorted(nodes),outgoing,incoming}}
}

/** Domain values may expose labelled prerequisites without changing payloads. */
export interface HasDependencies<N, K extends string, E> {
    dependencyKey(node: N): K
    dependencies(node: N): ReadonlyMap<K,E>
}
export function graphFromDependencies<K extends string,N,E>(
    nodes: readonly N[], tc: HasDependencies<N,K,E>
): ErrorsOr<LabelledGraph<K,N,E>> {
    const vertices = nodes.map(node => [tc.dependencyKey(node),node] as const)
    const edges = vertices.flatMap(([source,node]) =>
        [...tc.dependencies(node)].map(([target,label]) => [source,target,label] as const))
    return buildGraph(vertices,edges)
}
export function graphEdges<K extends string,N,E>(graph: LabelledGraph<K,N,E>): GraphEdge<K,E>[] {
    return [...graph.outgoing].flatMap(([source,targets]) =>
        [...targets].map(([target,label]) => [source,target,label] as const))
}
export const dependenciesOf = <K extends string,N,E>(graph: LabelledGraph<K,N,E>, key: K) => graph.outgoing.get(key)
export const dependantsOf = <K extends string,N,E>(graph: LabelledGraph<K,N,E>, key: K) => graph.incoming.get(key)
export const reverseGraph = <K extends string,N,E>(graph: LabelledGraph<K,N,E>): LabelledGraph<K,N,E> =>
    ({...graph,outgoing:graph.incoming,incoming:graph.outgoing})
export const graphKeyTypeclass = <K extends string,N,E>(graph: LabelledGraph<K,N,E>): NamedGraphTC<K> =>
    ({name:key=>key,displayString:key=>key,children:key=>[...(graph.outgoing.get(key)?.keys() ?? [])]})

/** Inclusive reachability; unknown roots are distinct from an empty result. Reuse the generic traversal. */
export function dependencyClosure<K extends string,N,E>(graph: LabelledGraph<K,N,E>, seeds: readonly K[]): ReadonlySet<K> | undefined {
    if (seeds.some(key => !graph.nodes.has(key))) return undefined
    const tc = graphKeyTypeclass(graph)
    return new Set(upstreamDependencyClosure(seeds,{dependsOn:tc.children},()=>true))
}
export const dependantClosure = <K extends string,N,E>(graph: LabelledGraph<K,N,E>, seeds: readonly K[]) =>
    dependencyClosure(reverseGraph(graph),seeds)
