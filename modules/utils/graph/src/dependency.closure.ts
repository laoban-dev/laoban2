/** Only the caller knows which links constitute computational dependencies.
 * An implementation can obtain these from compiled nodes, a display graph,
 * or a different representation. Ordering-only constraints are not implicit.
 */
export interface DependsOnTC<Node> {
    dependsOn(node: Node): readonly Node[]
}

/** Inclusive, iterative closure. The filter affects returned nodes, never
 * traversal, so dependencies remain reachable through nonmatching nodes.
 */
function closure<Node>(
    roots: readonly Node[],
    neighbours: (node: Node) => readonly Node[],
    filter: (node: Node) => boolean
): Node[] {
    const visited = new Set<Node>()
    const matched: Node[] = []
    const pending = [...roots].reverse()

    while (pending.length) {
        const node = pending.pop()!
        if (visited.has(node)) continue
        visited.add(node)
        if (filter(node)) matched.push(node)

        const next = neighbours(node)
        for (let i = next.length - 1; i >= 0; i--) pending.push(next[i]!)
    }
    return matched
}

/** Visit roots and all transitive upstream dependencies. Only the injected
 * typeclass determines the dependency edges; mustBeBefore is never inferred.
 */
export function upstreamDependencyClosure<Node>(
    roots: readonly Node[],
    tc: DependsOnTC<Node>,
    filter: (node: Node) => boolean
): Node[] {
    return closure(roots, node => tc.dependsOn(node), filter)
}

/** Visit roots and all transitive downstream dependents (consumers).
 * The complete node set is necessary to invert the injected dependsOn relation.
 * Only nodes supplied in `nodes` can be discovered as dependents.
 */
export function downstreamDependencyClosure<Node>(
    nodes: readonly Node[],
    roots: readonly Node[],
    tc: DependsOnTC<Node>,
    filter: (node: Node) => boolean
): Node[] {
    const downstream = new Map<Node, Node[]>()
    for (const node of nodes) {
        for (const dependency of tc.dependsOn(node)) {
            const dependents = downstream.get(dependency) ?? []
            dependents.push(node)
            downstream.set(dependency, dependents)
        }
    }
    return closure(roots, node => downstream.get(node) ?? [], filter)
}
