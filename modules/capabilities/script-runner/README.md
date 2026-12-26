# @laoban/script-runner

Port of the Haskell invocation planner, with a pure planning boundary and an injected command visitor.

- `expandWorkspaceRequest` acquires selected module knowledge from a prepared workspace, expands the requested named or ad-hoc script and closes over applicable module prerequisites.
- `expandScriptComposition` resolves active references recursively. Compatible definitions, contributions and program dictionaries share a group; every concrete call occurrence has its own identity. Mixed scopes join by member: workspace steps execute once per compatible group, module steps once per member. Active recursive references are errors.
- `eligibility` checks OS before evaluating guards, then renders required command/directory/reference text. Skipped instances retain their identity and relationships. Missing or invalid active templates fail planning.
- `wireModuleLinks` connects equivalent module occurrences and ordered workspace partitions, including transparent intermediates, with labelled dependency reasons. Reverse ordering uses the incoming module adjacency rather than outgoing; prerequisite expansion follows the corresponding direction for each occurrence. Only module links are reversed, not script edges or singleton barriers. `wireSingletonBarriers` adds explicit exclusivity fences using numeric authored occurrence order. A contradictory fence or multiple runnable singleton instances in a group fails validation.
- `normaliseExecutionPlan` validates all endpoints and cycles, contracts skipped nodes preserving reachability and reason provenance, optionally transitively reduces the graph, and produces a branded executable plan and topological generations. Reuses the graph and topological-sort libraries.
- `runExecutionPlan` interprets only that validated graph, using an injected asynchronous visitor. A hard failure blocks descendants; a soft failure still fails the invocation but releases dependants. Independent work continues. No filesystem or process concerns in the interpreter.

Planning does not invoke executors or mutate files. Real execution delegates to the reusable pull scheduler; the CLI selects the available CPU count by default. Status is retained as policy; the CLI decorates dispatch with durable observation when enabled. Multi-project discovery is deferred.

```sh
pnpm --filter '@laoban/script-runner' test
```

Tests adapt the Haskell composition/graph/runner scenarios and exhaustively verify reachability preservation for all forward DAGs on five vertices and all skip masks (32,768 cases). See [CLI](../../cli/README.md#running-configured-scripts) and [script configuration](../../config/scripts/README.md).

### Selection and contraction invariants (Phase 5b)

Selection restricts the initial module contexts and, after linked work is brought in, the retained invocation to the selected nodes plus their actual prerequisite closure. Guard skips instead contract vertices, preserving reachability and the reasons on surviving edges. Explicit singleton barriers are wired only after selection and before contraction; omitted barriers retain ordering. Repeated wiring is idempotent. An occurrence must have consistent scope even when skipped; a runnable singleton request cannot share its occurrence with any other runnable instance. Derived `selectedModuleNames` is not a program compatibility key.

The final plan exposes `singletons` (effective exclusivity of executable vertices, including natural singletons), separate from `Candidate.singleton` (authored request). This is diagnostic graph knowledge and not a new scheduling policy. It is independent of transitive reduction. A one-node earliest generation is not necessarily exclusive.

The additional Haskell regression ports check exact linked/guard reason provenance, mixed scopes and nested invocation frontiers, CLI selection and empty work, reduction/failure equivalence, and independent exhaustive oracles for 512 overlapping reference partitions and 512 flat DAG/guard/barrier combinations. The previous 32,768 contraction cases remain.


### Phase 6: parallel execution

`runExecutionPlan(plan, visitor, workers = 1, signal?)` classifies executor outcomes as release or block, then delegates to `runDag` from `@laoban/scheduler`. It never executes generations as batches. The results and warnings are projected back into stable plan order, independent of console publication order. Explicit and natural singleton exclusivity comes from the graph; the scheduler does not inspect singleton metadata. Unexpected visitor exceptions reject after joining cooperative peers. The visitor receives runtime exclusivity from the scheduler; the CLI decorates dispatch with session logging. Native process cancellation is deferred.

### Phase 9a/b: invocation intent

`resolveInvocationIntent` is pure: default make, explicit build or failing, reject conflicting modes. It also defines the clean-mode default for later wiring (clean without an explicit mode resolves to build). The CLI does not expose clean validation yet.

Pass the resolved intent into composition. Both module and workspace dictionaries receive authoritative typed `options.mode` and `options.clean`, overriding any authored options before grouping. Nested references, guards and commands see the same intent. The scheduler and executors do not see or interpret it. A module-scoped `make: true` step runs in build mode; make mode requires an explicit `impactedModules` snapshot in composition options. An unaffected step becomes an `unaffected` skipped candidate before command rendering, then contracts using the normal graph rules. Workspace commands do not use this shorthand. Failure retries provide an exact module predicate and validation set from status history; dependency ordering is retained but does not extend the selected set. The runner does not read status files.

### Phase 10: impact-aware validation

The CLI obtains Git knowledge once per make invocation; the pure module impact function lives in @laoban/module-discovery. The runner consumes the resulting affected-module set, not Git. In each compatible group it derives authoritative `selectedModuleNames`, `changedModuleNames` (selected directly changed members, or null when unknown), `impactedModuleNames` and `impactedModuleDirectories` (selected affected members and project-relative directories), `validationModuleNames`, `validationModuleDirectories` (relative to the project), `hasValidationModules`, and `allValidationModules`. Build uses every selected member for validation. An optional native workspace-directory inventory supplies `workspaceSelectionKnown` and `excludedValidationModuleDirectories` for the complement of each concrete validation set; if the inventory is unavailable or misses a selected directory, the complement is not authoritative. These derived variables are not grouping keys.

A workspace step's optional `selectModules` value template sees `workspaceModules`, the compatible group's authoritative member objects (`name`, project-relative `directory`, and `module` fields). The selected names narrow the group before make/build/failing validation and profile partitioning. Excluded members keep skipped dependency frontiers but have no command, report cleanup, archive, module status or profile attribution for that step. Profile reference timings cannot include excluded members. The derived variables are then recalculated from the remaining group and the original full project inventory.

The TypeScript configuration uses workspace commands guarded by `${hasValidationModules}`. Calculated variables in the language bundle map project-relative directories to filter arguments and join them into a common native pnpm command for compile and test. If one compatible group validates the entire discovered project, `allValidationModules` is true and pnpm runs without filters unless the verified native inventory identifies additional workspace packages. A narrowed selection or split group is never mistaken for the full project. Single-module validation retains its direct inclusion filter. For larger selections, when the native adapter provides a complete workspace inventory, the TypeScript workflow compares exact rendered inclusion and exclusion filters and chooses the shorter safe representation; it explicitly excludes the workspace root and unmanaged packages for filtered operations when necessary. Generic template validation and portable shell argument quoting reject unsupported shell/glob characters. The runner knows nothing about pnpm or its filter syntax. The executor, scheduler and session recording remain unchanged.

An entirely undefined root script fails once before session allocation, without per-module missing-script warnings. Partial script availability still reports which selected modules lack the script. An empty internal failing-mode probe remains a no-op.

### Workspace composition boundaries

Selection derives the group's template dictionary and the distinct eligible
and validation memberships. A partition decision describes either an
unchanged group or a split into member lists in materialisation order. Profile history is the
existing partition strategy. A shared materialiser renders concrete commands,
allocates split identities, resolves and validates reports (including archive
collisions across partitions), and exposes each member's dependency frontiers.
The recursive composition planner joins these frontiers. These internal
boundaries are technology-independent; the authored command, executor and
report definitions remain unchanged.

### Profile-guided workspace partitioning

A non-singleton workspace command can opt in with `profilePartition: {slowFactor: 4, minimumMs: 5000}`. A profile estimate is the median of up to five recent recorded attempts for the module's effective script and step. Within each compatible group, compare estimates with the lower median of known estimates (the lower middle value for even sample counts) (including unaffected members as reference timings, never as additional work): a module is slow if its estimate is at least the minimum and strictly greater than that reference times the factor. With fewer than two known estimates, keep the original group. At most `maxSlowRunners` eligible slow modules get independent groups per compatible group, ordered longest first (stable ties). The default is `2`; a value of `0` disables profile splitting. Unknown timings and any unisolated slow modules remain in one normal group. Other partition policies can still split commands independently. Make/build/failing selection takes place first. The derived template value `profileIsolated` is true only for the outliers separated by an actual profile split (not other singleton groups), and is preserved through capacity and dependency partitioning. The existing template variables are recomputed per group, and per-module report files and archives must be independent. All groups use the ordinary dependency frontiers and worker pool; no extra pnpm-specific executor exists. A subsequent step depends on its applicable groups. Workspace step profiling measures the elapsed span of all dispatched groups in the same occurrence; module report timings are unchanged.

History is optional: the CLI reads it only for a ready opt-in step, and missing or unreadable history leaves the original plan intact. The built-in TypeScript test step opts in (including the TypeScript demo). Native pnpm and test-runner concurrency remain per command, so multiple producers can increase total CPU load. Each workspace command retains its own elapsed measurement and log; overlapping durations are not summed.

An entirely undefined root script fails once before session allocation, without per-module missing-script warnings. Partial script availability still reports which selected modules lack the script. An empty internal failing-mode probe remains a no-op.

### Command capacity partitioning

An opt-in `commandPartition: true` refines the existing workspace profile
groups (or the original group when profiling does not split). The planner
asks an injected executor capacity port about a fully rendered request,
then repeatedly bisects rejected member lists. It does not count package
manager filters, inspect command syntax or assume a technology-specific
limit. Unchanged groups retain identity. Actual splits use the shared
materialiser and report/frontier machinery; no capacity probe runs a process
or touches reports. Every final command is checked before execution. The
native shell adapter applies conservative host budgets (7,000 UTF-16 units
on Windows, 100,000 UTF-8 bytes elsewhere), not a guarantee against shell
expansion or environment-size limits. The standard TypeScript compile and test workflows opt in, including new
projects and the migration workflow source.


### Forward and reverse workspace partitions

With either partition policy, `linksOrder: true` or `linksOrder: reverse`
intersects profile groups with dependency layers of the full module graph
before applying command capacity. By default every batch is an antichain: no member
depends directly or transitively on another member in that batch. This
prevents artificial cycles when compatible groups or profile groups interleave,
and avoids relying on a particular tool to honour order *within* a batch.
Layers constrain which modules can share a command, not the scheduler: link
edges connect the actual prerequisite and consumer batches, including across
projects and transparent modules. Independent batches can execute concurrently.
Reachable cycles are planning errors; disconnected cycles are irrelevant.

Only actual validation members seed ordering. With ordinary links order, build selection can bring in
transitive prerequisites (or dependants in reverse); make still respects impact,
and failing never adds extra members. Guard-excluded or unaffected modules
are transparent to workspace link wiring and retain their script frontiers.
Every final command and module report is rendered for its actual group.
CLI `--links-order forward|reverse|none` overrides ordering on module and
partitionable workspace steps. An unpartitioned workspace step is unchanged.
No package-manager syntax is involved. Dependency layering can produce more
commands than capacity alone, including one per member in a long chain.

A workflow may assert `nativeLinksOrder: true` or `reverse` for a native
tool that guarantees ordering within a single command. The planner still
validates the graph, and delegates only when the whole invocation is one
compatible group, profiling does not split it, the direction matches, and
the exact rendered request fits. Otherwise normal dependency layers and
capacity partitions apply. The native default preserves the requested
selection; an explicit CLI order retains ordinary closure semantics. This
keeps small builds fast without making the planner know about pnpm.

### Partition outcome barriers

A partitionable workspace occurrence with more than one runnable command
(capacity, profile, ordered or compatible-group partitioning) has one internal `aggregateOutcome` control node for its
runnable partitions. The partition commands keep their existing IDs,
reports, metrics and authored failure policy. Their scheduler nodes release
dependants on an ordinary command failure, so later ordered batches and
independent batches can still run. Forward and reverse link edges between
batches are unchanged.

Consumers outside the occurrence wait for the outcome barrier, which has
all participating partitions as prerequisites. The barrier blocks consumers
if any partition with `stopOnError: true` failed; soft failures still fail the
invocation but allow consumers to run. Genuine failures in preceding script
steps continue to block their dependants as before. The barrier has no
executor, visitor, log, metrics or separate command result. The command graph
remains available for reporting; the internal schedule includes the barrier
and the displayed generations omit internal control nodes.
