# @laoban/graph

Define generic graph, evaluator and accumulator typeclasses shared by planning and execution.

These interfaces express dependency and state-update contracts; they do not prescribe a CEL engine.

## Example

Supply the meaning of dependency edges rather than adapting your objects to a particular graph representation:

```ts
import {upstreamDependencyClosure} from '@laoban/graph'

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

## Labelled graphs

For finite authored graphs (for example dependency metadata), the Haskell graph contract is available alongside the existing typeclasses. `LabelledGraph<K,N,E>` indexes string keys, original node payloads and labelled dependencies; both outgoing and incoming indexes contain every node, including isolated vertices. Treat the returned maps, labels and payloads as read-only.

```typescript
import {buildGraph, dependenciesOf, dependantClosure} from '@laoban/graph';
import {valueOrThrow} from '@laoban/errors';

const graph = valueOrThrow(buildGraph(
    [['app', {name: 'App'}], ['lib', {name: 'Library'}]],
    [['app', 'lib', 'links']]
));
console.log(dependenciesOf(graph, 'app'));
console.log(dependantClosure(graph, ['lib']));
```

Edges point from dependant to prerequisite. `buildGraph` accumulates duplicate keys, repeated edges and missing endpoints as ErrorsOr failures. `buildGraphWith` accepts an explicit label combiner (old label, new label, in declaration order). `graphFromDependencies` interprets domain payloads via `HasDependencies`. `graphEdges` returns sorted source/target triples. `dependenciesOf` and `dependantsOf` distinguish an empty map on a known vertex from undefined for an unknown key. `reverseGraph` swaps direction and retains labels; `dependencyClosure` and `dependantClosure` reuse the existing iterative traversal and include the seeds. Unknown seeds return undefined. `graphKeyTypeclass` adapts the indexed graph to the existing named graph contract.

Cycles and self-edges are ordinary graph data. Use [topological-sort](../topological-sort/README.md) for cycle diagnostics and transitive reduction; neither facility is coupled to a domain or scheduler.

## Recursive graph acquisition

Port of Haskell's generic graph discovery. `discoverAll(source, root)` receives an already canonical root and a `FragmentSource<T>` with asynchronous fetch, reference extraction and declaring-name-relative resolution. It retains authored reference strings and their resolved identities in order, reads every reachable identity at most once, warns on duplicate references in one list, and permits cycles. The source owns name identity and all IO.

`dependencyOrder` is separate DAG validation: depth-first postorder preserves authored precedence and visits shared ancestors once. `traverseFragments` maps independent validations across acquired fragments and accumulates diagnostics. `renderTree` marks shared/cyclic references, optionally projecting a supplied edge filter. The topology is never mutated to display a reduced graph.
