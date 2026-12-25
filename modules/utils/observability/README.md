# @laoban/observability

Reusable observation capabilities, ported from the Haskell observability package. Operations accept narrow injected dependencies; CLI flags and application-specific system names belong to the application. There is no dependency on the CLI, filesystem, scheduler or any reporting service.

## Output, debugging and focus

`Output = (text: string) => void` writes exact text. Supply the host output explicitly (the CLI adapter exports `consoleOutput`), or use `discardOutput` or `newMemoryOutput()` for tests. Log and debug messages append their own newline.

```typescript
const focused = parseFocus('template,scripts,files');
const output = newMemoryOutput();
debug(system => isFocused(focused, system), output.write, 'template', () => 'compiling');
```

Focus is an exact, case-sensitive, comma-separated selection; whitespace and duplicates are removed. Empty focus means unrestricted. Focus never enables a capability. The caller selects it separately, for example `selectFocused(focused, noMetrics, metrics)`. Debug message and input/result description functions are not evaluated when disabled. Do not include secrets in descriptions.

## Metrics

```typescript
const {metrics, snapshot} = newInMemoryMetrics();
const observed = withMetrics(metrics, 'compile', result => result.ok, compile);
const result = await observed(project);
console.log(formatMetrics(snapshot()));
```

The reporter has synchronous increment and record operations. A counter is incremented without an await between reading and writing it, so interleaved promises sharing the sink in one JavaScript isolate do not lose updates. Worker threads/processes do not share this in-memory store; inject another sink if needed. Negative increments are supported. Recorded numeric samples retain insertion order. Snapshots are detached copies. The in-memory collector retains all samples; choose a different sink for unbounded collection.

`withMetrics` counts every attempt under the name, and counts returned failures (as defined by the caller) and thrown/rejected failures under `name.failure`. It preserves results and propagates operation failures. `noMetrics` returns the original operation without invoking the predicate.

## Profiling

```typescript
const {profiling, snapshot} = newInMemoryProfiling();
const measured = withProfiling(systemClock, profiling, 'compile', compile);
await measured(project);
console.log(formatProfileSummary(snapshot()));
```

Inject a clock with wall-clock time (for timestamps) and monotonic nanoseconds (for duration). `systemClock` uses Date and performance.now. Durations are recorded on success and failure, including asynchronous completion, and stored as numeric nanoseconds. `profileToOutput` displays each sample immediately; `profileToMetrics` uses an injected metrics sink. `formatProfileSummary` displays counts, cumulative total, mean, minimum and maximum in milliseconds, ordered by descending cumulative time and then name. Cumulative time can exceed elapsed time for overlapping or nested operations. `summariseSamples` is a pure, unit-independent calculation.

Disabled profiling returns the original operation without touching the clock. Unlike the Haskell implementation, no deep-forcing decorator is needed for ordinary eager TypeScript results. The decorators accept Promise-returning operations and synchronous observers. They do not suppress injected observer failures; a sink that must be best-effort should be selected at the composition boundary.

## Execution context

`ExecutionContext` groups the output, clock, debugging predicate and per-system metrics/profile selectors for orchestration. Use `defaultExecutionContext(output)` to construct it with an explicit output. It is an ordinary injected object, not global mutable state or a ReaderT emulation. `defaultExecutionContext(output)` writes to the supplied output and disables observations. `withOutput(context, output)` returns a scoped context with a different output and the same other capabilities. `logMessage` and `debugMessage` are convenience functions.

Tests port the Haskell focus, debug, metrics, profiling, summary and context contracts, with regressions for asynchronous interleaving, snapshot isolation and failures.

```sh
pnpm --filter '@laoban/observability' test
```
