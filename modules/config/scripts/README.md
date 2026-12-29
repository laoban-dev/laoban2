# @laoban/script-config

Port of the Haskell pure script configuration model. Parsing, local validation, associative composition and final resolution are independent of invocation planning, execution and CLI.

## Authoring and canonical fragments

Scripts can be strings, lists or objects with `description`, `requiresInit`, `hidden`, `script` and default step options. Steps are strings or objects with `command`, optional `name`, `dependsOn` and overrides.

```yaml
scripts:
  compile:
    description: Compile the project
  check:
    description: Check the project
    script:
      - script:compile
      - command: script:test
```

A language contribution may supply compile steps while a common fragment supplies the description. Keep module-specific ordering policies in the relevant language implementation; an unpartitioned native workspace compile does not use linksOrder. `parseScriptFragments` rejects unknown fields, invalid types, blank required text and invalid scope. `validateScriptFragments` checks local duplicate step names, commands and compiled guards without requiring completeness or resolving prerequisite names.

`mergeScriptFragments` has identity `{}` and is associative: step lists append in order; descriptions, `requiresInit`, `hidden` and individual defaults use last-present precedence. False, explicit null guard values and empty prerequisite lists are not treated as absence. Steps themselves are complete authored entries, not merged by name.

Set `hidden: true` on an internal script to omit it from root help. It
defaults to visible; a later contribution can explicitly restore visibility
with `hidden: false`. This is catalogue metadata only: all scripts remain
available to direct invocation, script references and administrative inspection.
It is not carried into resolved executable script definitions.

## Effective scripts

`resolveScripts` requires a nonempty description and at least one step, then resolves numeric IDs (starting at 1) and named prerequisites. Absent `dependsOn` means every preceding step; an explicit empty list means none. Named references can be forward or cross-fragment; unknown names, duplicate step names and cycles are errors. The graph and topological-sort libraries check cycles.

Executor syntax is open: `executorSyntax(['http'])` adds a recognized prefix without changing the parser. Recognized standard prefixes: `shell:` and `file:` (module scope), `global:` (workspace shell). Unrecognized prefixes remain shell text (including Windows paths and URLs). `script:` is composition, not an executor; an individual reference cannot set scope. Executor bodies must be nonblank.

For module commands and partitionable workspace commands, `linksOrder: true` executes dependencies before their consumers, `linksOrder: reverse` executes consumers before their dependencies, and `linksOrder: false` disables links ordering. Set it on a script as a default or on an individual concrete step as an override. Script references and unpartitioned workspace commands do not own module ordering.

Resolved defaults: guard true, linksOrder false, make false, stopOnError true, status false; singleton, directory and osGuard remain unset (null in the effective view). Scope override is separate from policy. Script references retain their names/templates; expansion and execution are later phases.

A concrete step can set `quiet: true` (also available as a script default) to
record output without displaying it when the command succeeds. The existing raw
instance log is replayed on failure; `--verbose` restores normal streaming or
replay. A step may override a quiet default with `quiet: false`. Neither the
execution plan nor result collection depends on console presentation.

## Environment initialisation

`requiresInit` is a script-level boolean, defaulting to false. A later
contribution can explicitly override it with false. The ordinary invocation
planner discovers whether any active script (including a nested script
reference) needs initialisation. It expands `initEnvironment` once per
participating project before that project's work. Define the initialiser as
a project-wide script, normally with a `global:` command; its definition
must agree across requiring members of the project. No initialisation is
added for wholly skipped work. Missing or recursive initialisation is a
planning error. Failure of any initialiser action blocks dependent work;
use the automatic requirement rather than an explicit reference to the
initialiser from the same invocation.

```yaml
scripts:
  initEnvironment:
    description: Install dependencies
    script: global:pnpm install
  compile:
    description: Compile
    requiresInit: true
    script: global:pnpm run build
```

The initialiser is part of the ordinary execution plan (including dry runs
and session logs), independent of local or worker dispatch. No package
manager or installation policy is built into the planner.

## Guards

A concrete workspace step may set `selectModules` to a native value template returning an array of distinct member names. The authoritative `workspaceModules` array exposes each compatible member as `{name, directory, module}` (project-relative directory and module fields). For example:

```yaml
selectModules: >-
  ${workspaceModules|filter('${item.module.test|default(true)}')|map('${item.name}')}
```

The selection is applied before impact selection and profile partitioning. It narrows both command selection variables and module report targets; an empty selection skips the command. Unknown or duplicate names, non-array results and non-string entries are errors. Use this on workspace commands, not script references or module steps. Standard TypeScript compile and test use the respective module-level `compile: false` and `test: false` opt-outs; absent flags default to true.

A guard may be a literal or an object with `value` plus optional `default` and `equals`. Only value is templated, and native values remain typed. Missing is distinct from false, null and zero; fallback is used only on missing. Equality is structural and noncoercing. Empty arrays and objects are truthy. `compileGuard` retains a reusable evaluator; `evaluateGuardDecision` distinguishes missing, rejection, fallback rejection and equality mismatch. Custom template functions can be supplied at validation and compilation.

Run source tests: `pnpm --filter '@laoban/script-config' test`.

## Step results

A concrete step may declare one `result` object or a list of result objects.
Use `scope: workspace` with `source: execution` to observe the actual
workspace command (the same opt-in as `status: true`). Use `scope: module`
for a module command, or `scope: modules` on a workspace command to
collect one report from each of that candidate's validation modules.

```yaml
variables:
  compileResults: tsc-results.txt
  testResults: test-results.json
# Within a concrete step:
script:
  command: 'global:pnpm -r run build'
  result:
    - scope: workspace
      source: execution
    - scope: modules
      clean: {file: '${compileResults}'}
      file: '${compileResults}'
      archive: '.laoban/results/${workspaceModuleOffset}/${compileResults}'
      extractor: grep
      extract:
        status: {pattern: 'error TS[0-9]+:', operation: none}
        errors: {pattern: 'error TS[0-9]+:', operation: lines}
        profile.durationMs:
          pattern: '^Total time:\s+([0-9.]+)s$'
          operation: single
          group: 1
          type: number
          scale: 1000
        metrics.compileErrors: {pattern: 'error TS[0-9]+:', operation: count}
```

The workspace command still runs once. Module reports resolve relative to
their module roots; a workspace or single-module report resolves relative to
the command working directory. Explicit `clean.file` must equal `file`.
Laoban checks all report paths before deleting any managed file, then runs
the producer and collects reports even after nonzero exit. Dry runs do not
clean or read reports. In make mode the `modules` targets are the same
selected/affected modules used to render the native workspace command, not
all modules in the project.

The adapters are `grep` for line-oriented text (see @laoban/grep) and
`jq` for JSON (see @laoban/jq-lite). Both produce the same object. The extracted object may
contain boolean `status`, string array `errors` and `warnings`, numeric
`profile.durationMs`, and a numeric `metrics` object. Metrics and diagnostics
require status; durations are stored in nanoseconds. Results carry the
producing execution's identity for the session log. Inspect full metrics with
`pnpm laoban admin status --full --json` and per-module durations with
`pnpm laoban admin profile`.

A missing report after a successful command is an evidence error unless
`optional: true` is set (for example, with pnpm --if-present). A missing
report after a failed command may mean the module never started and produces
no observation. Malformed reports are evidence errors after a successful
command; following a failed command, they are diagnosed and archived without
inventing an observation or adding a secondary failure. Evidence does not replace the actual exit code or dependency
scheduling policy. The current implementation expects independently named
files for overlapping producers (including simultaneous Laoban invocations);
explicit cleanup provides freshness, not a cross-process lock.

Report paths (`file`, `clean.file`, `archive`), grep patterns and jq queries use the
existing template evaluator. They are resolved when planning, with the
target module's dictionary for module reports, or the workspace dictionary
for workspace reports. A workspace producer thus still has one command even
when its report paths vary by module. `workspaceModuleOffset` and
`workspaceProjectOffset` are workspace-root-relative, unlike the existing
project-relative `moduleOffset`. For workspace reports use
`workspaceProjectOffset` (there is no single owning module).

Optional `archive` names a portable path beneath workspace-root
`.laoban/results/`. Laoban clears the previous archive for each selected
report before running the command. After all extraction, it copies the
original bytes exclusively to the archive and removes the temporary source;
malformed reports are archived too. Missing reports leave no archive for the
current attempt. Unselected modules' archives are untouched. Multiple
extractors can read a single raw report, but archive destinations must not
conflict. Copy failures preserve the original file and are evidence errors.
The archive is the latest raw report, not a session-versioned history file.
The archive path is included in full observation JSON. `laoban clean`
removes archives with other operational data.

For a JSON producer, `extract` is a jq-lite expression producing one object.
For example, the optional `bundles/jest` overlay after `bundles/typescript`
passes `--json --outputFile=test-results.json` to a package's Jest test script.
The same result definition uses this calculated variable:

```yaml
variables:
  testReportQuery: >-
    {status: .success,
    metrics: {tests: .numTotalTests, passed: .numPassedTests,
    failed: .numFailedTests, skipped: .numPendingTests,
    todo: .numTodoTests, suites: .numTotalTestSuites}} +
    ((select(.numTotalTestSuites > 0) |
    {profile: {durationMs: (([.testResults[].endTime] | max) - .startTime)}}) // {})
```

The shipped Jest overlay also retains failed assertion messages and, for
failed suites without assertion messages, the suite name and execution error
(e.g. a transform-cache or module-loading failure). It records failed suite
and runtime-error suite counts independently of failed assertions. Existing
migrated projects must update their local Jest overlay to receive this change.

A completed zero-suite report records the native counts and status without
a per-module suite duration. A nonempty report still needs valid timestamps.
No Jest dependency or special Jest executor is needed. The bundled TypeScript
configuration uses Node's summary schema by default; the Jest overlay
overrides only its calculated runner arguments and report query. The same
test command and normal result extraction work for full and failing retries.
Separate result-only steps and additional extractors can be added later.

### Release versions

The pure releaseVersion and bumpVersion helpers validate SemVer and increment
numeric components, removing suffixes. VersionState adds alpha, beta and rc
high-water marks. changeVersionState is a pure transformation: numeric base
changes reset counters, stage changes increment only the selected counter,
release removes suffixes and exact set maintains same-base high-water marks.
A stage selected from stable defaults to a minor bump. No stage ordering is
enforced. parseVersionState rejects invalid or inconsistent persisted counters.
The current version string and derived release tag are exposed to consumers;
counters remain internal. Any SemVer prerelease maps to `next`; a stable
version (including build metadata) maps to `latest`.

In a `profilePartition` policy, set `maxSlowRunners` to a nonnegative safe integer to cap isolated slow groups per compatible group. It defaults to `2`; `0` disables profile splitting. Remaining modules stay together.

A workspace command may opt into history-guided grouping using `profilePartition: {slowFactor: 4, minimumMs: 5000}`. The factor must be greater than one, the minimum a nonnegative integer in milliseconds. The policy is invalid on script references, module commands, explicitly exclusive steps and steps with workspace file reports. Partitionable commands must use the group selection variables to restrict their own work; each group is an independent invocation of the rendered command. Only per-module file reports are permitted; execution observations are still supported.

A non-singleton workspace command can opt in to capacity-based splitting with
`commandPartition: true` (at script or step level; a step can override it with
`false`). Use the per-group validation variables to constrain actual work, just
as with profile partitioning. The executor's capacity port judges the complete
rendered request. Oversized groups are bisected, with all commands and reports
re-rendered for each group. A command that cannot fit even for one member fails
planning. Module commands, script references, singleton commands, workspace
file reports are not supported with this option. For dependency-ordered work,
use `linksOrder: true` (forward) or `linksOrder: reverse` on a workspace command
with either partition policy. By default members in each ordered batch are independent;
actual link edges order batches without a global generation barrier. Commands
must restrict their work to the validation membership of each batch.

A command may also declare `nativeLinksOrder: true` (or `reverse`) when the
tool itself guarantees that direction for the requested selection. The planner
can keep a single compatible, fitting command without imposing artificial
partitions. If capacity, profiling, incompatible groups or an opposite order
require splitting, the planner orders the batches instead. Native workflows
retain their original selection in make/build mode; an explicit CLI links-order
override requests normal link closure. The option requires `commandPartition`.
