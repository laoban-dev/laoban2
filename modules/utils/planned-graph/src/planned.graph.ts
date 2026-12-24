import type {ErrorsOr} from '@laoban/errors'
import {value} from '@laoban/errors'
import type {NamedGraphTC} from '@laoban/graph'

/** The existing graph typeclass supplies identities and incoming dependencies. */
type PlanningGraphTC<G> = NamedGraphTC<G>

interface Position {
    readonly number: number
    readonly generation: number
}

/** Assign a stable number to each node, flattening the supplied generations. */
function numberNodes<G>(generations: readonly (readonly G[])[], graph: PlanningGraphTC<G>): ErrorsOr<Map<string, Position>> {
    const positions = new Map<string, Position>()
    const errors: string[] = []
    let number = 0

    generations.forEach((generation, generationIndex) => {
        for (const node of generation) {
            const name = graph.name(node)
            if (!name.trim()) errors.push(`Node ${number} ("${graph.displayString(node)}") has an empty name`)
            else if (positions.has(name)) errors.push(`Duplicate graph node "${graph.displayString(node)}"`)
            else positions.set(name, {number, generation: generationIndex})
            number++
        }
    })

    return errors.length ? {errors} : value(positions)
}

/** Reverse the existing children (dependency) edges into immediate downstream edges. */
function invertGraph<G>(
    generations: readonly (readonly G[])[],
    graph: PlanningGraphTC<G>,
    positions: ReadonlyMap<string, Position>
): ErrorsOr<Map<string, Set<string>>> {
    const downstream = new Map<string, Set<string>>()
    const errors: string[] = []

    generations.forEach((generation, generationIndex) => {
        for (const node of generation) {
            const name = graph.name(node)
            for (const dependency of graph.children(node)) {
                const dependencyName = graph.name(dependency)
                const previous = positions.get(dependencyName)
                if (!previous) {
                    errors.push(`${graph.displayString(node)}: Unknown dependency "${graph.displayString(dependency)}"`)
                } else if (previous.generation >= generationIndex) {
                    errors.push(`${graph.displayString(node)}: Dependency "${graph.displayString(dependency)}" must be in an earlier generation`)
                } else {
                    const dependants = downstream.get(dependencyName) ?? new Set<string>()
                    dependants.add(name)
                    downstream.set(dependencyName, dependants)
                }
            }
        }
    })

    return errors.length ? {errors} : value(downstream)
}

/**
 * Convert an already topologically sorted G[][] into H[][].
 * The factory receives the original node and the numeric indices of its
 * immediate downstream nodes. No CEL or canonical-node knowledge is required.
 */
export function makePlannedGraph<G, H>(
    generations: readonly (readonly G[])[],
    graph: PlanningGraphTC<G>,
    makeNode: (node: G, downstream: readonly number[]) => H
): ErrorsOr<H[][]> {
    const numbered = numberNodes(generations, graph)
    if ('errors' in numbered) return numbered

    const inverted = invertGraph(generations, graph, numbered.value)
    if ('errors' in inverted) return inverted

    return value(generations.map(generation => generation.map(node => {
        const names = inverted.value.get(graph.name(node)) ?? new Set<string>()
        const numbers = [...names].map(name => numbered.value.get(name)!.number)
        return makeNode(node, Object.freeze(numbers))
    })))
}
