# @laoban/planned-graph

Turn topologically sorted generations into numbered nodes and immediate downstream adjacency.

Sorting is an input prerequisite; the resulting graph holds numeric edges but no CEL interpreter or record reader.

## Example

Convert already sorted generations into numeric positions and immediate downstream links:

```ts
import {makePlannedGraph} from '@laoban/planned-graph'

type Node = {name: string, dependencies: Node[]}
const a: Node = {name: 'a', dependencies: []}
const b: Node = {name: 'b', dependencies: [a]}
const plan = makePlannedGraph([[a], [b]], {
    name: n => n.name, displayString: n => n.name, children: n => n.dependencies
}, (n, downstream) => ({name: n.name, downstream}))
// {value: [[{name: 'a', downstream: [1]}], [{name: 'b', downstream: []}]]}
```

The downstream number is the flattened node position, not a generation number.

## API

`makePlannedGraph(generations, graph, makeNode)` flattens already sorted generations, assigns stable numeric positions and supplies each node's immediate downstream indices to `makeNode`. It returns `ErrorsOr<H[][]>`.

It rejects duplicate or empty names, unknown dependencies and dependencies whose generation is not earlier than their dependent. Edges can skip generations; they are not inferred from adjacency in the sorted array.

## Source and tests

**Public entry points:** [planned.graph.ts](src/planned.graph.ts).

**Tests:** [planned.graph.test.mjs](test/planned.graph.test.mjs)


## Preparation versus execution

Number once after sorting. Retain the resulting graph alongside any execution plan or indexed state that refers to its numeric positions. Reordering otherwise equivalent nodes invalidates those positions; they are not durable business identifiers. The factory controls the shape of each prepared node.
