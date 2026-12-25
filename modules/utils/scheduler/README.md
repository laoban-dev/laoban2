# @laoban/scheduler

Reusable local pull scheduling of a finite dependency DAG. No knowledge of scripts, modules, scopes, guards, templates, exit codes, singleton requests or files.

```typescript
import {runDag} from '@laoban/scheduler';

const results = await runDag(graph, {workers: 4}, async (key, node, signal) => {
    const result = await doWork(node, signal);
    return {disposition: result.ok ? 'release' : 'block', result};
});
```

- `createReadiness` returns a `Readiness` interface implemented with per-invocation closure state. It projects a validated graph into an index per vertex, integer prerequisite counts, downstream index arrays, phases and an unfinished count. Transitions are synchronous; no STM or locks are needed in a single JavaScript event loop. Unknown claims, duplicate completion and impossible transitions fail.
- `createWorkQueue` returns a FIFO `WorkQueue` interface with private closure state. An empty open queue waits; closing a drained queue terminates pending pulls. The finite DAG bounds queue size.
- `runDag` seeds roots, starts at most the requested number of identical async worker loops (capped by vertex count), and returns terminal state for every vertex. Empty graphs start no workers. The scheduler validates acyclicity but never uses generations as execution batches. Work executes outside readiness transitions.

A completion records its ordinary result and either releases or blocks dependants. Release decrements immediate live dependants once; a transition to zero publishes exactly once. Block immediately marks all unexecuted descendants, even if other prerequisites still run. Converging failure paths are idempotent. Independent tasks continue. A blocked task has no invented result. Hard and soft failures are values supplied by the caller.

Unexpected visitor rejection stops new claims, signals cooperative cancellation using AbortSignal, wakes pending pulls and joins all running visitors before rethrowing the first reason. An optional caller signal follows the same protocol. A visitor owns its external cleanup and must cooperate for prompt cancellation. This cannot forcibly cancel arbitrary promises, shell processes or undo effects.

No generation barrier or special singleton scheduling: exclusivity is guaranteed by graph comparability. FIFO governs available work; concurrent finish order is nondeterministic. The optional comparison determines ordering of roots and immediately released siblings. No particular topological linear order is guaranteed even with a single worker.

## Verification

Adapted from Haskell ReadinessSpec and ConcurrencySpec: all legal interleavings of three-node forward DAGs and 27 outcome assignments, 750 seeded random DAGs versus an independent reachability/count oracle (including reduction), 270 simultaneous completion cases, bounded workers, queue closure, invalid transitions, cancellation and independent-branch progression. Tests use gates rather than elapsed-time comparisons.

```sh
pnpm --filter '@laoban/scheduler' test
```

The visitor receives a fourth argument, `{exclusive: boolean}`. The scheduler computes this synchronously before claim from ready (including delivered but unclaimed keys) and running counters. It is true exactly when this is the only ready key and there are no running visitors; it stays exclusive until completion. It is independent of script singleton metadata or generations.
