# @laoban/topological-sort

A generic TypeScript topological sort that groups nodes into **generations of independent work**. Each node can be processed only after its dependencies have been processed.

The library discovers reachable dependencies, handles shared nodes, detects circular dependencies, and returns either generations or descriptive errors using `ErrorsOr<T>` from `@laoban/errors`.

## Quick orientation

**In this README:** [Installation](#installation) · [Usage](#usage) · [API](#api) · [Circular dependencies](#circular-dependencies) · [Invalid graphs](#invalid-graphs) · [Performance](#performance) · [Source and tests](#source-and-tests)

**Responsibility.** Discover dependencies and arrange graph nodes into deterministic generations with explicit cycle and validation errors.

**Boundary.** The sorter does not execute nodes; consumers build numeric downstream graphs separately.

**Public modules.** [topological.sort.ts](src/topological.sort.ts).

**Tests.** [example.test.mjs](test/example.test.mjs), [topological.sort.test.mjs](test/topological.sort.test.mjs)


## Installation

```bash
pnpm install --frozen-lockfile # from the Laoban workspace root
```

## Usage

```typescript
import {topologicalSort} from '@laoban/topological-sort'

import type {GraphTC} from '@laoban/graph'

interface Calculation {
    name: string
    dependencies: Calculation[]
}

const graph: GraphTC<Calculation> = {
    displayString: n => n.name,
    children: n => n.dependencies
}

const a: Calculation = {name: 'A', dependencies: []}
const b: Calculation = {name: 'B', dependencies: []}
const c: Calculation = {name: 'C', dependencies: [a, b]}
const d: Calculation = {name: 'D', dependencies: [c]}

const result = topologicalSort(graph, [d])
```

On success, `result` is:

```typescript
{value: [[a, b], [c], [d]]}
```

`A` and `B` can be processed independently. `C` must wait for both, and `D` must wait for `C`. Ordering **within** a generation is not significant.

## API

### `Graph<Node>`

```typescript
export interface GraphTC<Node> {
    displayString(n: Node): string
    children(n: Node): Node[]
}
```

`children` returns a node's **dependencies**, not its dependents. Node identity uses JavaScript `Map` and `Set` equality; object nodes use reference identity.

`displayString` is used **only to format errors**. It is never used for node identity, traversal, generation ordering, or cycle detection.

### `topologicalSort`

```typescript
export function topologicalSort<Node>(
    graph: GraphTC<Node>,
    roots: Node[],
    options?: TopologicalSortOptions
): ErrorsOr<Node[][]>
```

The sort discovers every node reachable from the supplied roots. It returns `{value: Node[][]}` on success or `{errors: string[]}` on failure. An empty graph returns `{value: []}`.

### `TopologicalSortOptions`

```typescript
export interface TopologicalSortOptions {
    maxNodes?: number
}
```

`maxNodes` is optional and defaults to **1,000,000 distinct nodes**. Override it if needed:

```typescript
const result = topologicalSort(graph, [d], {maxNodes: 2_000_000})
```

The limit is checked before scheduling a newly discovered node. Shared dependencies count once. `maxNodes` must be a non-negative safe integer; zero permits an empty graph. It limits nodes, **not** dependency edges or total memory use.

## Circular dependencies

For a graph with `A → B → C → A` (arrows mean “depends on”), the sort cannot produce generations. It returns an error identifying a representative cycle, such as:

```text
Cannot sort the dependency graph: 1 circular dependency group found. Each group may require one or more dependencies to be removed or changed.
Cycle 1: A → B → C → A. These nodes depend on one another, so none can be calculated first.
```

The library identifies cyclic **strongly connected components**. It reports one representative cycle per component, not every possible cycle. A node that depends on a cycle but is not itself cyclic is excluded from cycle diagnostics.

At most **100** cyclic components are retained for diagnostics. The algorithm still counts all cyclic components, and reports the total. Once the cap is reached, subsequent components are counted without retaining their members. Representative paths are constructed only for retained components. The reported cycles follow graph traversal order, not alphabetical order.

## Invalid graphs

The library reports:

- Null or undefined roots or dependencies.
- Self-dependencies and multi-node cycles.
- Multiple independent circular dependency groups.
- Exceeding `maxNodes` or supplying an invalid `maxNodes` value.

Invalid dependency entries found during discovery are accumulated. Sorting and cycle detection proceed only if discovery succeeds. Exceeding the node limit stops discovery immediately.

The supplied `Graph` implementation must honour its TypeScript contract. Exceptions from `children` or `displayString`, or an invalid return value from `children`, are programming errors and are not converted to `ErrorsOr` results.

## Performance

Let **V** be the number of distinct reachable nodes and **E** the number of distinct dependency edges.

| Operation | Time complexity |
|---|---|
| Dependency discovery | O(V + E) |
| Building the reverse dependency index | O(V + E) |
| Sorting into generations | O(V + E) |
| Identifying cyclic components, when needed | O(V + E) |

All traversal is iterative, avoiding recursion-related call-stack overflow on deep graphs.

The implementation uses dependency discovery, Kahn's algorithm for generation sorting, iterative Tarjan strongly connected component detection, and iterative depth-first search to construct representative cycle paths. Cycle detection runs only when unresolved nodes remain after sorting.

Memory usage depends on the graph, its edges, and the output generations. A long chain necessarily produces many one-node generation arrays.

## Source and tests

- `src/topological.sort.ts` — discovery, generation sorting, cycle detection, and diagnostics.
- `test/topological.sort.test.mjs` — tests covering ordering, shared dependencies, node limits, deep graphs, and bounded cycle reporting.

The package uses `@laoban/errors` for result handling and no external graph-processing library.

## Using the sorted result

Generations describe dependency order, not a guarantee of independent external side effects. Parallel execution also requires callers to establish resource independence. If sorting reports a cycle or missing dependency, do not execute a partial order as though preparation succeeded.

## Labelled graph diagnostics and transitive reduction

`cyclicComponents(graph)` returns all cyclic strongly connected components, including singleton self-links, sorted by key. Each group is a set of mutually reachable vertices, not a claimed traversal path. Vertices merely blocked by a cycle are not themselves cyclic. Unlike bounded sort-error text, this inspection API returns every group.

`reduceAcyclicGraph(graph)` reuses the existing generation sorter. On a DAG it returns the unique minimal edge relation with the same reachability; all original vertices and payloads survive, retained edges keep their exact labels, and removed labels are not transferred. The original graph is unchanged. If any cycle is present, reduction returns the original graph with a warning; requiring a DAG for execution is a separate policy.

The reduction algorithm follows the Haskell design: visit prerequisites before dependants, rank them, and consider each source's latest direct prerequisites first, using previously computed inclusive prerequisite coverage. This can retain quadratic space for closures in the worst case, unlike the linear-space traversal/sort APIs. The exhaustive small-DAG tests verify reachability, minimality, idempotence, label preservation and ordering independence.

`exclusiveVertices(graph)` returns the vertices transitively comparable to every other vertex (or errors for a cyclic graph). A single-node generation alone is not sufficient. The Haskell two-direction frontier algorithm runs in O(V + E) time and linear space; exclusivity is invariant under transitive reduction. Tests compare it with a pairwise reachability oracle for all 1,024 forward five-vertex DAGs.

## Weighted critical path

`weightedCriticalPath(graph, weights)` finds a longest prerequisite-first
chain in a dependency DAG using the existing topological sort and adjacency
maps. All graph vertices must have nonnegative bigint weights. The result
contains an ordered path and an exact total duration; empty graphs return
an empty path and zero. Cycles and missing/invalid weights fail through
ErrorsOr. Equal-length candidates use deterministic lexical predecessor and
terminal tie breaks. Dynamic programming requires linear work after sorting.
The utility knows nothing of sessions or profiling.
