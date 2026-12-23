import {downstreamDependencyClosure, upstreamDependencyClosure, type DependsOnTC} from './dependency.closure.js'

export function graphNeighbourhood<Node>(nodes: readonly Node[], roots: readonly Node[], tc: DependsOnTC<Node>) {
    const upstream = new Set(upstreamDependencyClosure(roots, tc, () => true))
    const downstream = new Set(downstreamDependencyClosure(nodes, roots, tc, () => true))
    return {
        upstream: nodes.filter(node => upstream.has(node)),
        downstream: nodes.filter(node => downstream.has(node)),
        nodes: nodes.filter(node => upstream.has(node) || downstream.has(node))
    }
}
