/** Latest per-node outcomes and the nodes executed in this run. The outcome
 * is entirely consumer-owned; inactive nodes do not update either field. */
export interface NodeExecutionState<Outcome> {
    readonly outcomes: Readonly<Record<string, Outcome>>
    readonly executed: readonly string[]
}

/** Supply an outcome map only when projecting multiple runs into one history.
 * The default keeps each live run independent of its previous state. */
export function makeNodeExecutionState<Outcome>(order: readonly string[], previous?: NodeExecutionState<Outcome>,
    outcomes: Record<string, Outcome> = Object.assign(Object.create(null), previous?.outcomes)) {
    const ranks = new Map(order.map((name, index) => [name, index]))
    if (ranks.size !== order.length) throw new Error('Duplicate graph node name')
    const executed: string[] = []
    const state: NodeExecutionState<Outcome> = {outcomes, executed}
    return {
        state,
        record(name: string, outcome: Outcome) {
            const rank = ranks.get(name)
            if (rank === undefined) throw new Error(`Unknown graph node: ${name}`)
            outcomes[name] = outcome
            if (!executed.includes(name)) {
                const index = executed.findIndex(other => ranks.get(other)! > rank)
                executed.splice(index < 0 ? executed.length : index, 0, name)
            }
        }
    }
}
