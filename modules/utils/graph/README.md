# laoban-graph

Define generic graph, evaluator and accumulator typeclasses shared by planning and execution.

These interfaces express dependency and state-update contracts; they do not prescribe a CEL engine.

## Example

Supply the meaning of dependency edges rather than adapting your objects to a particular graph representation:

```ts
import {upstreamDependencyClosure} from 'laoban-graph'

const dependencies: Record<string, string[]> = {
    balance: ['opening', 'transactions'], opening: [], transactions: []
}
const required = upstreamDependencyClosure(
    ['balance'], {dependsOn: name => dependencies[name]}, () => true
)
console.log(required) // ['balance', 'opening', 'transactions']
```

## Contracts

- `GraphTC<Node>` exposes a node's children and diagnostic display text.
- `NamedGraphTC<Node>` adds a stable name; `EvaluationGraphTC<Node>` additionally exposes CEL expression text for compatible evaluators.
- `EvaluationData<Input, Acc, Variables>` holds `input`, `acc` and `variables`.
- `AccumulatorTC<Data, Acc>` creates, retrieves and updates the accumulator; `set` returns a material-change flag.
- `NodeEvaluator<Node, Data>` returns that flag to downstream planning.

`makeAccumulatorTC(empty)` is a minimal adapter whose `set` always returns `true`. Use an accumulator with real equality/change detection for incremental execution.

## Source and tests

**Public entry points:** [graphs.ts](src/graphs.ts).

**Tests:** [dependency closure](test/dependency.closure.test.mjs), [neighbourhood](test/graph.neighbourhood.test.mjs), [execution state](test/graph.state.test.mjs).


## Dependency neighbourhood

`graphNeighbourhood(nodes, roots, tc)` uses the injected dependency typeclass to return inclusive upstream, downstream and combined closures in source order. It knows nothing about the computational graph's authored paths or temporal semantics. The specialised display graph package re-exports this operation.

`NamedGraphTC<Node>` supplies named graph identities without requiring expression text. `EvaluationGraphTC<Node>` extends it for existing CEL-aware evaluators; generic planners and executors can use the smaller contract.

## Choosing a graph capability

This package is the vocabulary (typeclasses and dependency queries), not a scheduler. Use [topological-sort](../topological-sort/README.md) to establish execution order, [planned-graph](../planned-graph/README.md) to assign numeric node positions; Laoban’s scheduler is a separate capability (not implemented yet). Consumers supply the meaning of node names, edges and material change.
