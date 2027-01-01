# Laoban 2 — TypeScript

Laoban 2 follows the Haskell design, reusing proven generic TypeScript libraries from COBOL-TS where their contracts fit. The Laoban packages use the `@laoban` npm scope; the standalone demonstration workspaces retain their own identities.

## Engineering workbench

```powershell
laoban serve
laoban serve --directory C:\git\cobol-ts
laoban serve --port 8091 --no-open
```

In a Laoban development checkout use `pnpm laoban serve`. The workbench
binds only to 127.0.0.1, opens the default browser unless suppressed, and
stops with Ctrl+C. The optional machine-local `.laoban/config.yaml` setting
is `serve: {port: 8090}`; ports must be integers from 1 to 65535.
The command-line port overrides the configured value. No configuration is
required for the common case. The selected project is fixed for the server
lifetime; Refresh rereads its identity, version and Git observation.

The Overview, Workers, Sessions, Tasks, Patches, Git and Releases pages are implemented; other navigation destinations
explicitly indicate that their inspection views are not yet implemented.
Overview is a compact health dashboard. It links to the existing inspection
views, shows the planner's verification and outstanding action count, enabled
threads, available workers, the latest recorded workspace quality measurement
and committed changes since a local ancestral release tag. A recorded check
is not evidence for a different or dirty working tree; local tags are not
proof of publication. Missing evidence is unavailable, not zero. Refresh
rereads observations without running tests or quality measurements. Project
metadata is in expandable details; full commit messages remain on Git.

Workers uses the same configured communication directory and heartbeat/JCL
diagnostics as `laoban admin worker list`. It shows pool capacity, worker
availability, expired heartbeats, concurrency, current project/revision,
session, last observed validation stage and elapsed time. It refreshes
every five seconds while the page is open. Click View log or Latest log
to inspect the selected registration's accepted script console (last 64 KiB);
the full replay/follow remains available through `laoban admin worker log`.
Observing workers does not create a pool, remove expired registrations,
dispatch jobs or request stops.

Sessions uses the same recorded history, timeout classification and log
resolution as `laoban admin sessions`, `admin status` and `admin log`.
Filter the latest sessions by status, command, session or commit; open one
to inspect saved Git revisions, child invocations, observed workspace
timings, command/module results and failure reports. Active markers indicate
recorded membership, not proof of a live process. Missing events, timing or
completion evidence is explicitly unknown. The list and incomplete detail
refresh every five seconds; selected log tails are bounded to 64 KiB.
Completed details can be refreshed manually.

Tasks and Patches use the same read-only planner and evidence projections as
`laoban task status --all --json` and `laoban patch status --json`. Tasks is a
compact activity navigator: task IDs and integrated patch counts since the
latest ancestral local release tag, with the selected task's commit subjects
and outstanding actions in the middle and the same release range's Git history
on the right. Select an integrated patch or commit to synchronise both panes
by exact revision; ordinary commits remain visible without a task. Tasks without observed changes or actions
are hidden by default; Show inactive tasks reveals them. Closed tasks with
changes or outstanding actions remain visible. Expand recorded task evidence
for full delivery attempts and resolution details. Counts use the same
release comparison as `laoban release changes`, not inbox ZIPs, checks or
publication records; without a local release tag they cover observed history.
Incomplete/ambiguous history and unavailable counts are labelled. Click the
project or selected-task ignored count to inspect that exact retained evidence
in Patches, including recorded sessions, reason and Git references where known.
Ignored items are not outstanding actions or verification.
Patches shows admissions, rebase/failure/verification and ignored evidence,
recommended next actions and recorded delivery history. Git shows the current
working tree and the reachable commits observed by the planner, including
delivery provenance where recorded. Follow exact Git revisions and session
IDs between views, including sessions outside the recent history window.
Refresh runs a new inspection. No delivery is received, verified, ignored,
resolved or committed by the GUI.

Releases shares the local Git history, comparison and patch membership
queries with `laoban release history/show/changes/patch`. Inspect version tags,
including off-branch releases, changes at HEAD since an ancestral release,
and recorded patch provenance. Follow exact commit, task and recovered
session links. Local Markdown release notes are displayed from the existing
`docs/releases/<version>.md` convention, including the intended configured
version for HEAD. They are working-tree files, not proof of publication.
Refresh rereads local evidence; no tags, notes, sessions or release state are
modified.

The workbench is not a
remote service. Neither mutation endpoints nor arbitrary file serving are
provided. The project metadata query is shared with `laoban version` and
does not require loading the module graph or scripts.

The GUI uses packaged browser assets for installed Laoban (no runtime
build); source execution builds from the Laoban checkout, not the selected
project. Clean Git source caches complete assets by full commit SHA under
`.laoban/cache/gui/`. Dirty, unborn or unavailable Git source builds fresh
disposable assets on every launch. Build failures never reuse stale assets;
source changes during a build prevent caching under the old commit.
Normal compilation builds release assets into the GUI package's
`dist/gui` and publication includes those assets through the standard
package allowlist. See [GUI module](modules/gui/README.md).

## Environment workers

See [managed Windows workers](docs/worker/README.md) for bootstrap, service
management, diagnostics and rolling release updates.

The shared communication directory defaults to `~/.laoban/worker-communication`
for the current user; no worker configuration is required. Override it in the
machine-local `.laoban/config.yaml` (see `.laoban/config.example.yaml`) to share
a pool across machines. This is independent of `localWorkers`, which controls
scheduler concurrency. All settings below are optional.

```yaml
workers:
  directory: C:/laoban/communication
  workingDirectory: C:/laoban/worker-workspaces
  dispatch: true
```

Run `laoban admin worker start` in one terminal (or add `--name build-1` for a
persistent cache); in another,
run `laoban admin worker list` (or `--json`) and
`laoban admin worker stop <worker-id>`. Start runs in the foreground; stop
requests a graceful shutdown after accepted work. Every process has its own
registration ID; startup shows its name, registration ID and cache kind.
Registration expiry does not remove job evidence.

For unattended workers, supply an explicit machine runtime file. No project
checkout is required to start, list, log or stop a worker in this mode:

```powershell
laoban admin worker start --name build-1 --config C:/laoban/worker.yaml
laoban admin worker list --config C:/laoban/worker.yaml
laoban admin worker stop <worker-id> --config C:/laoban/worker.yaml
```

The file uses the same settings as `.laoban/config.yaml`. Relative config paths
are resolved from the caller's directory; relative communication and cache paths
are resolved from the explicit file's parent. A missing or invalid explicit
file is an error. Sync still discovers the developer project separately; use
`--directory` to select it. For a service account, use explicit absolute paths
and a share accessible to that account (not an interactive mapped drive).

Synchronise an explicitly selected live worker from the developer's local
repository:

```powershell
laoban admin worker sync <worker-id>
laoban admin worker list --json
```

The developer repository is authoritative, not its remote. Sync captures the
committed HEAD and the explicit project name in that commit. Uncommitted and
untracked files are never sent. The worker advertises a map of project names to
verified checked-out SHAs in its heartbeat. A full bundle is used for unknown
history, an incremental bundle for known common history, and no bundle if the
worker is already at the requested SHA or has it in the advertised commit's
ancestry. The sender does not fetch from or push to any remote.

JCL and any bundle are published together under a date-and-sequence directory
(e.g. `jcl/2026-12-26-001`), independent of sessions. The worker
imports into its private cached repository and checks out the exact SHA
(detached HEAD). A bad bundle, missing prerequisite or checkout error fails
the JCL; it is not silently retried. Separate project names have separate
repositories. Unnamed workers use a new OS temporary directory, retain their
caches while running, and remove that directory on graceful shutdown. An abrupt
termination may leave temporary files for normal OS/operator cleanup. Set a
unique stable `--name` for each worker to reuse its cache after restarting. For
named workers, `workingDirectory` is local to the worker (defaults to
`~/.laoban/worker-workspaces`); do not share this directory between machines.
Private repository paths use short numeric directories (e.g. `w001/p001`)
with identity metadata beside the checkout. This preserves Windows path space.
A named cache is exclusively owned while a worker runs. The lock records
local OS boot evidence when available. After a reboot, a named worker may
reclaim its previous lock if the evidence positively identifies an earlier
boot of the same host. Windows uses the System startup event; Linux uses the
kernel boot ID. Keep the cache on a local disk. Unavailable or malformed
evidence, legacy locks and same-boot crashes fail closed: remove the reported
`.active-...` lock manually only after confirming the worker and its child
processes have stopped. Heartbeat expiry alone never grants cache ownership.
Registration cleanup does not remove repository caches or JCLs.
Stop old workers before upgrading; older hash-named caches are left intact
and new short caches are populated by full bundles on first use.

With `workers.dispatch: true` as the default policy, ordinary committed-source
configured scripts (including post-delivery checks) are offered to idle
execution-capable workers. The
developer's checkout is not used for execution. Patch receive still commits
first; it offers that exact integrated commit even if a newer delivery has
since advanced HEAD. Workers use their own configured concurrency limits and
execute one invocation at a time. `laoban <script> --local` forces local execution;
`laoban <script> --worker` forces
worker execution even when dispatch is false or omitted. The two flags are
mutually exclusive. An explicit worker request requires a configured pool and
clean committed source; it fails rather than silently running locally.
Dirty direct scripts, planning, JSON/full presentation, and `--failing` remain local; the latter
depends on initiating-machine history. Administrative commands and ad-hoc `run` are local only.
Dispatch is disabled by default. Use `--local` for scripts requiring developer-local
state, credentials or side effects (such as publication).

The worker calls its already loaded command application in a fresh invocation
context scoped to its private checkout, using the same script plan as local
execution. It does not start another Laoban process or reload the developer
checkout; restart the worker to pick up implementation changes. External
commands still run in child processes. Dependency setup is project-defined: a script
may declare `requiresInit: true` (default false). Laoban runs the project's
`initEnvironment` script once, before the required work, in either execution
environment. Composed scripts inherit the requirement from their active
children; dry runs include the initialiser without executing it. A failed
initialiser blocks dependent work. For example:

```yaml
scripts:
  initEnvironment:
    description: Install project dependencies
    script: global:pnpm install
  compile:
    description: Compile the project
    requiresInit: true
    script: global:pnpm run build
```

There is no worker-specific install command or dependency freshness heuristic.
Git ignored build artifacts and dependencies remain cached. Worker checkout modifications are not copied back to the developer;
if a script modifies its source, the exit outcome is retained but no unchanged-source
revision proof is issued. Patch verification requires that proof. Projects must
ignore their normal generated script output and
machine-local configuration.

An explicit rejection permits another offer; an ambiguous or accepted offer
whose heartbeat expires fails without reassignment or local fallback. With no
available worker the initiator waits and prints a message every 20 seconds.
Waiting messages identify the script or delivery (including its allocated
patch number when known) and show the observed available/busy/stopping pool
capacity, or the assigned worker and its last heartbeat age.

Run `laoban admin worker list` from another terminal to see capacity, heartbeat
age, current JCL, script, exact requested revision, worker uptime, configured
parallelism and elapsed time since acceptance. Job acceptance time comes from
the active heartbeat when available (older workers use the acceptance file
timestamp). Uptime is time since worker registration, not time spent working.
Durations are wall-clock ages and can include suspension. Unspecified pnpm/Node
limits are shown as default, and a job's explicit `--workers` overrides its
local scheduler limit. When available, the existing
JCL console supplies the last compact validation stage and last output age.
This is an observation, not a guarantee that the stage is still executing;
quiet output alone does not imply a stalled worker. Missing evidence is
reported as unavailable. Expired registrations observed during that list are
reported then cleaned up as before; this is not a historical worker log.
`--json` retains the array of live registration/heartbeat records and adds
per-worker diagnostic fields. No additional worker state or polling service
is required. Restart workers to pick up application changes. Older registrations
may not report uptime or concurrency; those values are shown as unknown.
Worker names are primary in the list; registration IDs remain in `--json`
and are displayed for ambiguous names.

```powershell
laoban admin worker log worker3
laoban admin worker log worker3 --follow
laoban admin worker log worker3 --jcl 2026-12-28-007
```

Log replays the selected JCL's existing console output, preserving partial
lines and streamed UTF-8. It selects the live worker's current job or most
recent accepted script job when idle. A registration ID can be used instead
of a name; duplicate live names require the ID. New offers retain the worker
name in the JCL, so older jobs remain accessible after worker restart;
historical offers without that name may need their original registration ID.
`--follow` stays with the selected job until its result, then drains the last
bytes; it never starts, stops, retries or follows another job. It reports
missing evidence or an unfinished job with no live owner explicitly. This
command does not change the console verbosity of the original execution.

Console output is streamed from the JCL; session logs are snapshotted there
during execution, and complete session evidence and newly appended observations
are imported into the initiating session after the result. Late evidence stays
in the JCL and does not revise the recorded outcome. Shared filesystem access
is trusted; no HTTP or authentication protocol is involved. Submodules and
arbitrary remote commands are not supported in this phase.

## Development

Requires Node.js 24.7+ and pnpm (version pinned in package.json).

Git uses LF for text files on all platforms (`.gitattributes`); binary files
are unchanged. Existing tracked CRLF files are not bulk-rewritten by this
policy change. Once outstanding deliveries have been integrated, run
`git add --renormalize .` in a clean working tree, review the staged
line-ending changes and commit them separately.

```sh
pnpm install --frozen-lockfile
pnpm run laoban
pnpm test
```

Development uses standard Node conditional exports and ts-node in transpile-only mode. Workspace package manifests declare a `development` entry pointing at TypeScript source before the compiled `types` and `default` entries. The development CLI, tests and TypeScript enable this condition; ordinary Node uses the compiled entries. `pnpm run laoban ...` and `pnpm test` work without any workspace dist directories and never use stale compiled workspace modules. `pnpm run build` separately type-checks, emits CommonJS and packages demos; the installed CLI needs only compiled artifacts.

The root build command delegates to `pnpm -r run build`. pnpm discovers packages using `pnpm-workspace.yaml` and orders them by their declared workspace dependencies. Each package runs its own TypeScript incremental compilation and keeps its cache in `dist/.tsbuildinfo`. There are no TypeScript project-reference lists to update when adding packages or dependencies. Deleting a package's entire dist removes its cache, so the next build recreates it. Use `pnpm --filter '@laoban/cli...' run build` to build the CLI with its dependencies only. The init package also packages the demo catalogue.

The root test command runs all workspace Node test suites against source without building. Use `pnpm run check` for compilation followed by tests. Imported COBOL-TS tests use the standalone Jest `expect` assertions and native Node test/mocking infrastructure. The lockfile fixes the toolchain.

## Diagnosing a failed run

Laoban prints copyable log commands when execution fails. Use `laoban admin log`
for the newest session, `laoban admin log -p @laoban/session` for a particular
package, or `laoban admin log --session 002-test` for the newest session matching a
partial ID. The global `--clip` option copies the stdout of any command to the clipboard as well as printing it (including partial output on failure). Use `laoban admin sessions` to find earlier runs. See the
[history commands](modules/commands/history/README.md) for details.

## Foundation

- [ErrorsOr](modules/utils/errors/README.md): expected failures and composable warnings.
- [Records](modules/utils/records/README.md): object combination, paths and shared JSON types.
- [JQ-lite](modules/utils/jq-lite/README.md): pure compiled JSON queries and keyed object transformations.
- [Graph](modules/utils/graph/README.md): graph contracts and dependency closures.
- [Topological sort](modules/utils/topological-sort/README.md): dependency generations and cycle diagnostics.
- [Observability](modules/utils/observability/README.md): injected output, focus, metrics and monotonic profiling.
- [CLI transport](modules/utils/cli-transport/README.md): portable declarative command registration and memory adapter.
- [Planned graph](modules/utils/planned-graph/README.md): validated numbered downstream adjacency.

These replace the empty outcome and DAG packages from the bootstrap. Script invocation now uses the generic graph and topological-sort libraries. A generic pull scheduler executes the validated plan with a configurable number of local workers.

The original TypeScript and standard demos remain fixtures. The TypeScript demo uses pnpm independently of the root pnpm workspace.

## Archive the current workspace

```sh
pnpm run laoban admin zip
```

Creates a numbered review ZIP in the enclosing Git working tree, with Git-style and Laoban override selection. Authored .laoban configuration is included by default; local operational data remains excluded. See [directory walker](modules/capabilities/directory-walker/README.md), [filesystem](modules/utils/filesystem/README.md), [local walker adapter](modules/capabilities/directory-walker-local/README.md), [local filesystem adapter](modules/utils/filesystem-local/README.md), [archive behaviour](modules/capabilities/zip/README.md) and [ZIP adapter](modules/capabilities/zip-io/README.md).

Review ZIPs include `.laoban/review.json` with the Git revision and working-tree status.

### Receive an AI change delivery

```powershell
laoban task start "Workers"
laoban task restart workers
laoban task list
laoban patch receive
laoban patch status
laoban patch threads
laoban patch status --all
```

`task restart` creates a fresh source and context handover for a new AI conversation
without creating a new development thread. The task title, ID and previous
deliveries remain unchanged. Start and restart copy the AI prompt automatically and print the ZIP path and next steps; attach the ZIP without extracting it. Both are recorded as ordinary sessions.

`patch status` shows outstanding deliveries, project verification and handover evidence; `patch threads` groups outstanding work by development thread. `patch status --all` retains the recorded delivery history. Laoban finds incoming delivery ZIPs in the configured Downloads directory,
checks whether they apply, commits the newest eligible change and advances its
local development-thread tag before running the project check. A failed check
retains the commit for fix-forward development. A conflict produces a fresh
review ZIP and rebase request instead. See the
[delivery format and workflow](modules/commands/patch/README.md). The
[AI delivery instructions](.laoban/AI_DELIVERY.md) are included in every
initialised project and its review archives.

Use `laoban task list` for a simple inventory: active tasks followed by
closed tasks, alphabetical within each group, with IDs and section counts.
It does not calculate patch status or verification.

Close a development task with `laoban task close "Workers"` to stop accepting
new deliveries for it, or use `laoban task reopen workers` to resume intake.
Both accept an exact thread ID or an unambiguous task title and preserve
existing commits, history and verification evidence.

Durable local task and delivery state lives in `.laoban/state/`: the thread
registry, patch-number counter and pending receipt.
It is not configuration, source or disposable cache. Laoban reads and writes
application state exclusively under `.laoban/state/`; legacy application files
in Git administrative directories are ignored. Both forms of `laoban admin clean`
preserve this directory; source review archives exclude it. Git tags remain in Git.

Verification is derived only from retained sessions, including a terminal check
progress event recorded before handover. Former per-revision check files and
registry check summaries are ignored; if session evidence is deleted,
verification becomes unknown until another check establishes it.

## CLI and observations

`laoban`, `laoban --help` and `laoban help` list the nearest project's declared
scripts with their inherited descriptions, followed by the main commands.
Set `hidden: true` on an internal script to omit it from help; override with
`hidden: false` in a later contribution. All scripts remain callable. Help
reads only recursive project configuration, not module descriptors or execution plans. Outside a workspace, built-in help
remains available; malformed configuration reports why scripts cannot be listed.

Administrative commands `zip`, `init`, `clean`, `debt`, `config`, `update` and `log` are now
listed under `laoban admin --help`. Their former root paths still work but are
omitted from root help. Use `laoban <script>` or `laoban script <script>` (also
useful for a script whose name collides with a built-in command).

```sh
pnpm run laoban --help
pnpm run laoban admin zip --metrics --profile --focus files,zip
pnpm run laoban admin systems
```

See [CLI composition](modules/cli/README.md) and the [Commander adapter](modules/utils/cli-commander/README.md).

## Version information

Run `laoban version` (also `laoban --version` or `laoban -V`) from any
directory, including outside a project. It reports the Laoban version (or
`locally` when no release manifest is available), Node.js, V8, OS, architecture,
pnpm and the nearest project's name and version if available. Missing or broken
project configuration is reported without suppressing the runtime versions or
failing the command. Add `--clip` to copy the report for troubleshooting.

## Project inspection

```sh
pnpm run laoban admin modules
pnpm run laoban admin components
pnpm run laoban admin modules -c '^foundation$' --json
pnpm run laoban admin modules --directory demos/typescript
```

Laoban discovers its own authored modules, groups them by component and supports regex selection. See [configuration acquisition](modules/config/contributions/README.md) and [module discovery](modules/config/modules/README.md). Child workspace composition remains deferred. Effective module knowledge is available through the strict inspection commands below.

## Module dependency graph

```sh
pnpm run laoban admin module-graph
pnpm run laoban admin module-graph --no-reduction
pnpm run laoban admin module-graph --json -m '^@laoban/cli$'
```

The graph validates the entire acquired workspace before filtering. It retains labelled dependencies and reports cycles rather than refusing inspection. Reduction is a view, never a change to authored knowledge. See [CLI documentation](modules/cli/README.md).

## Opt-in quality metrics

Define enforcement in the project's version-controlled `.laoban/metrics.yaml`:

```yaml
architecture:
  components:
    enforcement: gate
  hexagonal:
    enforcement: ratchet
    values:
      configuration: 13
      execution: 11
      cli: 10
      foundation: 0
      workspace: 0
  no-classes:
    enforcement: gate
  no-implementation-inheritance:
    enforcement: gate
```

Architecture is the first metric family. Counts are measured per policy and
component, including clean components. An omitted policy or `ignore` is not
acquired; `monitor` acquires and publishes evidence without debt warnings or
enforcement; `warning` reports debt without failing; `gate` requires the metric
target (zero for architecture); `ratchet` errors on a regression and warns
while debt remains within its baseline. Improvements in one component cannot
offset regressions elsewhere. Workspace-level findings use the reserved
`@workspace` scope and unassigned modules use `@unassigned`; component names
beginning with `@` are escaped with `@component:`. New scopes of an
initialised ratchet start at the metric target. A removed baseline scope needs
explicit removal from the config; missing observations are never treated as
zero. Failed/incomplete acquisition fails gate/ratchet and warns for warning or monitor
mode, even when the partial count is within budget.

```sh
laoban admin quality status
laoban admin quality status --component '^cli$'
laoban admin quality status --component '^cli$' --module command-script --top 5
laoban admin quality status --full --color
laoban admin quality status --json
laoban admin quality check --json
laoban admin quality ratchet --initial
laoban admin quality ratchet --tighten
laoban admin quality ratchet --force
```

Quality status acquires the existing workspace evidence once, and presents a
component heat map with gate counts and actual/limit ratchet cells. Use
`--component` or `--module` (case-sensitive regexes over displayed scope/module
names) to drill into modules, with absolute sizes, excess cyclomatic complexity
per 100 functions, and bounded source hotspots. `--full` adds monitored metrics;
`--color` opts into ANSI colouring (plain text by default, including clipboard).
A question mark means unavailable measurement, not zero; a dash means not
applicable. Module counts are observations rather than module ratchet limits.
The whole workspace determines the verdict and available ratchet improvements,
even when a presentation filter is applied. Status never writes reports or
changes ratchet baselines. `--json` returns the structured selected view and
whole-workspace problems and improvements. The earlier `admin metrics check`
and `admin metrics ratchet` paths remain compatible; historical metrics stay
under `admin metrics`.

Initialise after setting `enforcement: ratchet` without `values`. Tighten
retains improvements only. Force explicitly accepts current values, including
regressions (identified in the output). Exactly one option is required. Only
ratchets are updated, and failed/incomplete measurements never update the file.
Check and publication never modify baselines. Commit intentional baseline changes.

The common bundle measures quality as a workspace singleton before compile/test
and during release preflight; it does not depend on impacted-module selection.
The ordinary result recorder publishes complete numeric values and warnings/errors
to session history, including failed enforcement, and archives the structured
report to `.laoban/results/quality-metrics.json`. Inspect with
`laoban admin metrics --script qualityCheck` (or `--script releasePreflight` for release preflight); the existing historical metrics
command still works. Partial measurements remain in structured evidence, not
as complete numeric observations. Direct admin inspection is read-only.

Run `laoban admin architecture` for detailed findings, `--by module` or
`--by defect` for different grouping, `--summary` for the count matrix, or
`--json` for structured findings, measurements and enforcement decisions.
Presentation never filters measurements. Projects without metrics.yaml retain
legacy `architecture.policies` as gates; move the policy list to metrics.yaml
rather than configuring both. Exact class/inheritance whitelist metadata may
remain under `architecture.classWhitelist` and `architecture.inheritanceWhitelist`
in laoban.yaml without `policies`. See
[quality-metrics](modules/config/quality-metrics/README.md).

### Complexity monitors

Opt in to the following independent measurements (Laoban itself uses all five
in monitor mode):

```yaml
complexity:
  if-statements: {enforcement: monitor}
  switch-statements: {enforcement: monitor}
  file-length: {enforcement: monitor}
  function-length: {enforcement: monitor}
  react-function-length: {enforcement: monitor}
```

Cyclomatic complexity is also available as `cyclomatic-complexity`. Its
ratchet sums excess above 10 per function, independently for production and
tests in each component. Raw scores and the count of functions above 10 are
reported without enforcing an individual-function limit.

See [code-complexity](modules/config/code-complexity/README.md) for measurement
definitions, scope and report examples. These are signals for review, not a
score or a prescription to remove particular constructs. A monitor does not
warn about debt, change a ratchet, or fail a check for high values.

Complexity text drill-down never changes acquisition, enforcement or recorded
evidence:

```sh
laoban admin metrics check --by module --component '^cli$' --top 10
laoban admin metrics check --module '^@laoban/command-migration$' --top 0
laoban admin metrics --compare
laoban admin metrics --compare --session <session-id> --against <earlier-session-id>
```

The comparison uses recorded workspace quality snapshots, not live Git or a
new metric store. See the complexity module documentation for baseline
eligibility, missing values and rate denominators.

### Architecture policies

- `components`: validates component membership, declared direct dependencies, declared and observed component cycles, unknown module links and module cycles. All link categories participate by default; optionally select the observed component graph using `architecture.componentGraph`. Unknown links and module cycles always use all categories.
- `publish-dependency`: a publish-enabled module must have only publish-enabled internal production (`links`) and peer (`peerLinks`) dependencies. Development-only edges (`devLinks`) are exempt; missing runtime targets are findings. Publication defaults to enabled when `module.publish` is absent, as in the publication guard; an explicit value must be boolean true to enable it. No source, manifest or language adapter acquisition is needed. Set `publish-dependency: {enforcement: gate}` under `architecture` in `.laoban/metrics.yaml`. This checks declared publication intent, not registry visibility or installability.
- `membership`: metadata-only validation of module component references and project-defined roles. Configure `architecture.roles` and optional `architecture.requireRole` / `architecture.requireComponent` in `.laoban/laoban.yaml`; enable the policy using the ordinary enforcement setting in `.laoban/metrics.yaml`. All three project settings are optional; required roles need a non-empty vocabulary. The quality check reports module and descriptor details, permitted values and corrections. No source analysis is needed. When enabled alongside `components`, membership findings are counted only by `membership`.
- `role-dependency`: checks direct authored module links (production, development and peer) against the project-defined `architecture.roleDependencies` matrix. Enable independently in metrics.yaml; combine with membership to enforce role assignments. Both endpoint roles, module names and scope appear in findings. No language acquisition is needed.
- `component-ownership`: checks the physical directory of each known component member against its component's declared workspace-relative directory roots. Enable independently of membership or dependency permissions.
- `required-module-files`: checks literal module-relative files (for example `README.md`) in all modules, independently of language, role and source selection. No file content is read.
- `hexagonal`: a module without a role is behaviour. A module can explicitly declare `role: adapter` or `role: composition` (or `role: behaviour`) in its module details. A module has at most one role; the former plural `roles` syntax is no longer supported. Adapters and behaviour may live in the same component. Only adapters may acquire external production or peer dependencies or reference technology-specific ambient globals. Behaviour and adapters may depend on behaviour; composition may depend on behaviour and adapters. Development/test edges are exempt from the role rules, not the component rules.
- `language-conformance`: counts authored source files that do not conform to the declared module language, including tests, test support and module tooling. For TypeScript, each `.js`, `.jsx`, `.mjs` or `.cjs` file is one violation; `.ts`, `.tsx`, `.mts` and `.cts` conform. Generated outputs, dependencies, vendored code and explicit test fixture directories are excluded. Initialise existing debt with `enforcement: ratchet` and `laoban admin metrics ratchet --initial`. This file-level metric does not prove that files are type-checked: include tests in the type checker as they are migrated. Workspace-level tooling outside any declared module is not yet measured by this module-language rule.
- `no-classes` and `no-implementation-inheritance`: check class declarations/expressions and class extends clauses independently. Interface extension is allowed. A whitelist entry is an exact workspace-relative file and class name plus a nonempty reason: `{file: modules/example/src/integration.ts, name: ExternalAdapter, why: Required by external API}`. Anonymous classes cannot be whitelisted.

#### Project-defined dependency policies

In `.laoban/laoban.yaml`, declare permissions and optionally select the
observed component graph:

```yaml
architecture:
  roles: [portable, application, infrastructure, assembly, test]
  requireRole: true
  requireComponent: true
  roleDependencies:
    portable: [portable]
    application: [portable, application]
    infrastructure: [portable, application, infrastructure]
    assembly: [portable, application, infrastructure, assembly]
    test: [portable, application, infrastructure, assembly, test]
  componentGraph:
    excludeRoles: [test]
```

Enable each policy independently in `.laoban/metrics.yaml`:

```yaml
architecture:
  membership: {enforcement: gate}
  role-dependency: {enforcement: gate}
  components: {enforcement: gate}
```

The matrix must have exactly one row for every declared role. An empty row
allows no dependencies; permissions are direct rather than transitive.
Unknown role names in the configuration are errors. Missing or unknown module
roles are membership findings, not matrix violations. Unknown links remain
component findings. The role matrix checks all authored scopes regardless of
component graph selection.

`componentGraph.includeScopes` defaults to `[production, peer, development]`;
`excludeScopes` removes scopes from that set. These names correspond to
`links`, `peerLinks` and `devLinks`. `excludeRoles` drops edges with either
endpoint in a listed role. These filters apply together to observed component
edges, permission checks (including exceptions) and observed component cycles.
They do not filter membership, unknown module links, declared component
validation, declared component cycles, module cycles, scheduling or the
specialised hexagonal policy. Omit the selector to retain the full graph.
See [architecture policies](modules/config/architecture/README.md#dependency-policies)
for details.

#### Physical ownership and required files

Declare each component's permitted roots in `.laoban/components.yaml`:

```yaml
core:
  description: Reusable core
  directories: [modules/core, legacy/core]
  dependsOn: []
```

In `.laoban/laoban.yaml`:

```yaml
architecture:
  requireComponent: true
  requiredModuleFiles: [README.md, docs/contract.md]
```

Enable the checks in `.laoban/metrics.yaml`:

```yaml
architecture:
  membership: {enforcement: gate}
  component-ownership: {enforcement: gate}
  required-module-files: {enforcement: gate}
```

When ownership is enabled, every declared component needs a non-empty
`directories` list. Roots are literal, case-sensitive, slash-separated paths
relative to the workspace. A root admits itself and its descendants, not
similarly named sibling directories; `.` explicitly admits the whole workspace.
The check constrains the declared component, not inferring membership from
location; overlapping roots are allowed. Membership remains a separate check
for missing or unknown assignments. Required files are relative to each module
directory (including root modules), must be ordinary files and are checked even
when ignored by source discovery or when the module has a test role. Neither
policy requires a language adapter; acquisition errors cannot pass as zero
violations. Both are opt-in and use the ordinary gate, monitor and ratchet
mechanisms. See [module conventions](modules/config/architecture/README.md#module-conventions).

TypeScript acquisition reads the resolved module `contributions.package.json.dependencies` and `peerDependencies` maps, not generated package.json, and recognises literal package imports, Node built-ins and Node-specific ambient names in source. Ambient references appear as `hexagonal/external-global` (one per name per source file, with the first reference location); they participate in the same component ratchet. The list of Node-specific names and the local binding rules live in the TypeScript adapter. Development dependencies and test files are excluded from import, class, inheritance and ambient-global policies (not language conformance) (test directories and *.test/spec.* files); the Laoban walker respects project ignore rules, and generated declarations and dist/node_modules are excluded. The TypeScript syntax tree identifies classes, inheritance and literal import forms without confusing comments or text with code. Other languages can supply the same facts through a language adapter, with an injected reader for native manifests. See [architecture](modules/config/architecture/README.md), [architecture-typescript](modules/config/architecture-typescript/README.md) and [architecture-local](modules/config/architecture-local/README.md). This first implementation does not determine whether an adapter contains inappropriate application behaviour, resolve arbitrary dynamic imports or identify external dependencies contributed solely by a template. Review those responsibilities from a source ZIP; no AI integration or policy DSL is required.

## Critical path profiling

```sh
pnpm laoban compile --build
pnpm laoban admin profile --critical-path
```

Compare measured workspace elapsed time, cumulative compiler time and the
estimated longest prerequisite chain using timings from the same execution.
Partial runs show explicitly incomplete timing coverage instead of reusing
older samples. The model is the current authored dependency graph, not actual
scheduler timing. See [history commands](modules/commands/history/README.md#critical-path).

## Workspace execution timeline

```sh
pnpm laoban admin profile --script test --timeline
pnpm laoban admin profile --script test --timeline --full
```

The timeline reports recorded workspace command start/finish offsets, elapsed
time, observed module membership and peak concurrent groups. Unlike the
dependency-chain estimate, it measures overlap directly. See [history commands](modules/commands/history/README.md#workspace-execution-timeline).

### Impact analysis profiling

Use the existing per-invocation profiling context when integrating a delivery:

```powershell
pnpm laoban patch receive --profile --focus impact
```

To measure the same production service without integrating anything, resolve two
immutable revisions. The profile excludes CLI startup and command setup:

```powershell
$before = git rev-parse HEAD~1
$after = git rev-parse HEAD
pnpm laoban patch impact $before $after --profile --focus impact
```

This read-only diagnostic emits the compact impact receipt and the usual
profile summary. It never allocates a session or changes a Git revision.
`impact.total` is elapsed wall time; `impact.acquire` measures the parallel
acquisition barrier, with before/after modules and changed paths reported
separately. Historical `impact.discover` includes directory walking (`impact.walk`), descriptor reads
(`impact.git.blob`) and codec parsing (`impact.parse.yaml` or another registered
format); the remaining acquisition time includes Git revision/tree setup
and reader teardown. `impact.compare` includes graph construction and ripple
calculation, measured separately for both sides. These nested and overlapping
samples are cumulative, not additive wall time. Working-tree acquisition
has the outer acquisition timing but does not use the historical read/parse
instrumentation. Profiling is opt-in and does not change or persist the receipt.


## Profile native integration-test processes

When a test module is slow, inspect the cost of its native Git, Node, pnpm
and other subprocess calls without changing the normal test or scheduler
configuration. From the repository root in PowerShell:

```powershell
$profile = (Resolve-Path .laoban/tools/profile-test-processes.ts).Path
pnpm --filter @laoban/command-patch test --test-concurrency=10 --require $profile
```

The optional preload measures native child-process calls made by each test
process, including synchronous fixture setup and asynchronous adapter calls.
It prints the existing profiling summary (calls, total, mean, min, max in
milliseconds), broken down by Git subcommand and process category, followed
by per-test-file elapsed (from the preload starting) and cumulative Git/other process times. The test
runner wall time is reported separately; the parent test-worker lifetimes
are not counted again. Raw command arguments and environment values are
not recorded. The ordinary test command, test results and session history
are unchanged. For a single test file append its path after the flags.

For the worker integration scenarios, the same preload also reports named
stage wall times (setup, startup/readiness, local and remote invocations,
transfers, verification, shutdown and cleanup). These timings are separate
from cumulative subprocess totals; the long-lived worker process may overlap
many stages. Run just the two worker test files with:

```powershell
pnpm --filter laoban test --test-concurrency=10 --require $profile test/worker-script.test.ts test/worker-sync.test.ts
```

The stage checkpoints are inert without the preload. Failure teardown closes
any active stage so that failed scenarios still provide timing evidence.
Both worker integration tests share a 60-second bounded wait for native worker
startup (including boot evidence and reopening cached repositories); ordinary
job/heartbeat waits are unchanged. Startup failures identify the attempt, worker
name, observed registrations and recent child stdout/stderr. To diagnose a
worker startup failure without repeating a full publication check, run the
worker integration tests in isolation:

```powershell
pnpm --filter laoban test --test-concurrency=1 test/worker-script.test.ts test/worker-sync.test.ts
```

For GUI temporary-directory cleanup failures, run `test/serve-health.test.ts`
in the same way.

This is diagnosis, not a substitute for the complete release check.

Completed process lifetimes are cumulative, not CPU time. Overlapping lifetimes may exceed elapsed time. A launched
process that itself launches subprocesses is measured only at the launch
boundary, unless the preload also runs in that child. In-process CLI
computation and filesystem operations are not separate rows. Test processes
that are forcibly terminated may not write a profile. Temporary per-process
samples are combined at the end of the run and removed.

## Strict test compilation

The Laoban repository opts into a single workspace-wide test type check through
`testTypecheckCommand` in its project configuration. `check` runs it after
production compilation and before executing tests. Projects that do not
configure this variable skip the step.

```powershell
pnpm laoban testTypecheck
pnpm exec tsc -p tsconfig.tests.json --pretty false
```

The shared `tsconfig.tests.json` inherits the production strict compiler options,
checks TypeScript tests and test support across modules, and emits no JavaScript.
It uses a single ignored incremental cache. Native Node still runs tests from
source with the existing transpile-only loader; the separate type check makes
type errors fail verification rather than silently bypassing them. Existing
JavaScript tests remain runnable during the language-conformance ratchet migration.

## Profile-guided test parallelism

Use `pnpm laoban test` or `pnpm laoban check` as usual; the TypeScript
bundle initialises dependencies once per invocation. The TypeScript test
bundle automatically uses recent per-module timings to isolate at most two
substantially slower modules per compatible group into their own filtered pnpm
commands, with all remaining modules in one normal group. Set `maxSlowRunners` in the bundle's
`profilePartition` policy to change the limit, or use `0` to disable
profile-based splitting. No module-specific configuration is needed. The first
run (or absent/corrupt history) retains one command per compatible group.
Node and Jest remain separate where configured. Preview the result with
`pnpm laoban test --build --dry-run --full`. The worker limit applies to
the groups; pnpm workspace concurrency and native test concurrency apply
inside each command, not across all commands.

See [profile partitioning](modules/capabilities/script-runner/README.md#profile-guided-workspace-partitioning)
for the policy and timing semantics.

## Configuration inheritance

```sh
pnpm run laoban admin config tree
pnpm run laoban admin config tree --no-reduction
pnpm run laoban admin config view --stage fragments
pnpm run laoban admin config view --stage canonical --json
pnpm run laoban admin config view --stage merged --context context.yaml
pnpm run laoban admin config view --stage effective --context context.yaml
```

For this repository, the context file can contain `language: typescript`. This selects the TypeScript bundle. Configuration inspection now acquires parent fragments by canonical file identity, validates them independently, evaluates inheritance guards, merges partial scripts and resolves complete script definitions. No steps execute. See [configuration](modules/config/contributions/README.md), [script configuration](modules/config/scripts/README.md), and [typed templates](modules/utils/template/README.md).

## Effective module knowledge

```sh
pnpm run laoban admin variables -m '^@laoban/cli$'
pnpm run laoban admin variables -m '^@laoban/cli$' --full --json
pnpm run laoban admin scripts --directory demos/typescript -m '^hello$'
```

These commands build the actual evaluation dictionary for each selected module from resolved module metadata and inherited configuration. Module descriptors can use `parents` to inherit shared metadata (see [module knowledge](modules/config/modules/README.md#module-metadata-inheritance)); filter module/component listings with `--role <pattern>`. There is no manually supplied context file. Variables inspection never resolves final scripts; scripts inspection resolves definitions without expanding references, evaluating step guards or executing anything. See [module knowledge](modules/config/modules/README.md#module-knowledge).

## Named file templates and generation

Set `templates: templates` in `.laoban/laoban.yaml` to discover named folders
under `.laoban/templates/`. Select one with `template: name` in module metadata.
Every ordinary file is managed by default, except the optional root
`template.yaml` descriptor. A module can override the catalogue via a
workspace-relative `templates: .laoban/alternate-templates` path.
Explicit name-to-file registrations remain supported. Single-parent inheritance is additive;
the effective language is resolved before existing language guards.

```sh
pnpm laoban admin templates
pnpm laoban admin templates --json
```

[Template configuration](modules/config/templates/README.md) describes the
authoring format. [Generation](modules/capabilities/generation/README.md) is the
pure byte-producing pipeline: copy, expand, combine JSON/YAML and inject typed
data using the existing libraries. The separate updater compares generated
bytes with existing files, previews or applies changes, respects ownership and
initialisation groups, and never deletes obsolete files.

```sh
pnpm laoban admin update --dry-run
pnpm laoban admin update --module '^@laoban/errors$' --dry-run --json
pnpm laoban admin update
```

As with scripts, updates default to the current module when invoked inside one;
use `--all` for the whole selected workspace. Before planning any writes or
version changes, update validates internal `links`, `devLinks` and `peerLinks`
against the entire discovered module graph (the same validation as
`admin module-graph`). Selection restricts writes, not link validation.
See the generation README for the preflight and write-safety contract.

## Run scripts

Text dry runs summarise consecutive identical module commands within each execution generation (e.g. `29 modules> file:rmFile(.node-test-state.json)`). Add `--full` to see each working directory and command. JSON and explicit plan/generation views always retain the full detail.

```sh
pnpm run laoban pwd --directory demos/typescript
pnpm run laoban check --directory demos/typescript --dry-run
pnpm run laoban check --directory demos/typescript --dry-run --full
pnpm run laoban check --directory demos/typescript --generational-plan
pnpm run laoban compile --directory demos/typescript -m '^hello$' --dry-run
pnpm run laoban run "shell:echo hello" -m '^@laoban/cli$'
pnpm run laoban compile
pnpm run laoban check --make
pnpm run laoban check --build
pnpm run laoban check --failing
```

The TypeScript bundle delegates compile and test to native recursive pnpm invocations, sharing the same directory filters via calculated template variables when validation is narrowed. Full validation uses unfiltered commands; empty validation skips both. Check composes compile then test. Native tools own dependency ordering and incremental compilation; even build mode retains compiler caches. Module-scoped scripts such as removeArtifacts retain ordinary selection unless explicitly authored with `make: true`. The mode defaults to make: changes are attributed to modules, then transitive consumers are included using links/devLinks. Unchanged prerequisites are excluded. Build validates all selected modules; use a full build if prerequisite artifacts are missing. Shared/unowned changes or unavailable Git history fall back to full validation. Failure retries use the latest recorded module status for the requested script and its effective composed scripts, without using Git or dependency expansion for selection. No failing status means no retry; ordinary successful observations remove modules from the next retry. The same pure invocation planner handles dry runs, graph inspection and actual execution. See [CLI invocation](modules/cli/README.md#running-configured-scripts), [script runner](modules/capabilities/script-runner/README.md) and [execution](modules/capabilities/execution/README.md).


For module scripts, `linksOrder: true` runs dependencies first; `linksOrder: reverse` runs dependants first. Set it as a script default or on a concrete module step. To override it for a particular invocation, use `--links-order forward`, `--links-order reverse` or `--links-order none`. Reverse ordering can bring additional dependant modules into a filtered selection, so preview destructive scripts with `--dry-run --full` first.

### Test runners

Import both `bundles/node-test` and `bundles/jest` after `bundles/typescript`.
Set the project default in `properties.testRunner` (this repository uses
`node`), or override with top-level `testRunner: jest` in a module's
`module.laoban.yaml`. Only the selected runner contributes its arguments
and result extraction. Node uses native persisted failure state; Jest uses
its own cache. Ordinary make/build runs the full selected test suites.
See [CLI test-runner configuration](modules/cli/README.md#control-local-workers).

## Local parallel execution

```sh
pnpm run laoban check --workers 4
pnpm run laoban compile -w 8
```

Set a machine-local default in the optional, git-ignored `.laoban/config.yaml`:

```yaml
local:
  workers: 4
```

Without configuration the default is the number of logical CPUs available to Node (`os.availableParallelism()`). CLI overrides a valid file. Workers pull ready nodes as soon as their prerequisites complete; generations are for inspection, not execution barriers. See [scheduler](modules/utils/scheduler/README.md) and [runtime config](modules/config/runtime/README.md).

### Session output

Each top-level script allocates one session in `.laoban/sessions/` and captures one log per concrete instance. Nested Laoban subprocesses in the same workspace inherit that session (including publication's prepare/check/upload/cleanup calls). Each retains its own plan, optional events and result under `invocations/`, and only the enclosing command finalises the session. Other workspaces, standalone commands and dry runs retain their original semantics. Status, profile and metrics use the shared session ID and root invocation name; invocation IDs distinguish repeated child calls. The session history shows one row for the top-level command and retains its starting Git snapshot, with the ending Git snapshot in the result when recording is enabled. When the commit changes, the history table shows the ending commit and message separately. Runtime-exclusive tasks stream live, other tasks replay their closed logs on completion. Each working directory receives a convenience `.log` containing completed logs from the current session. See [session recording](modules/capabilities/session/README.md) for machine-local configuration and guarantees.


### Initialise a project

```powershell
pnpm run laoban admin init --list
pnpm run laoban admin init --all --directory examples
pnpm run laoban admin update --directory examples/typescript --dry-run
pnpm run laoban admin update --directory examples/typescript
pnpm --dir examples/typescript install --frozen-lockfile
pnpm run laoban check --directory examples/typescript
```

The command accepts an optional project directory name, defaulting to the
selected demo name. The demo defaults to `typescript`; `--directory`
specifies the parent (default: current directory). For example,
`laoban admin init my-app --demo react --directory examples` creates
`examples/my-app`. Use `laoban admin init .` to initialise the parent itself.
`--all` creates one child per available demo beneath the parent. It cannot be
combined with a project name, demo selection or `--list`; `--force` remains
optional. The complete batch is preflighted before any writes.
Keep disposable `examples/` out of Git. To reset all demo children (including
local changes and build artifacts), run:

```powershell
pnpm laoban admin init --all --directory examples --force --nuke
```

The parent and unrelated siblings are preserved. Managed files such as module
package.json, tsconfig.json and pom.xml are intentionally absent after init;
`update` creates them. No dependencies are installed by init.

The source projects live in `demos/` (standard, typescript, java and react). Each contains its own managed template catalogue. Add a directory to add an init example; there is no per-demo CLI registration. Builds package them as ZIPs plus a catalogue in `modules/capabilities/node-init/dist/demos/`. Development initialisation reads live demos; the compiled CLI reads the packaged files. Neither executes code or installs dependencies. Use `--demo-root demos` for live template development; `--force` replaces only matching ordinary files. See [initialisation](modules/capabilities/init/README.md).

## Cleanup

```powershell
pnpm laoban admin clean --dry-run
pnpm laoban admin clean
pnpm laoban admin clean --last 20
pnpm laoban admin clean --full
pnpm laoban admin clean-empty
pnpm laoban admin clean-empty --all
```

Operational cleanup retains the last ten session IDs and their status/profile records by default.
Both retained and full cleanup remove the disposable .laoban/cache/ tree, including
when it contains invalid cache data. It is not a source of session evidence.
Use --last to change retention or --full to remove all sessions, history, latest report archives and ordinary local .log files. Neither mode removes build artifacts. Empty directory cleanup previews trees
without visible content; only --nuke enables deletion, including hidden
contents in selected trees. Review the preview first. Both commands respect
Git pruning by default and protect nested projects. See the
[cleanup CLI documentation](modules/cli/README.md#operational-cleanup).

## Managing Laoban's own modules

Laoban uses its own `.laoban/templates/typescript` catalogue entry to manage
all module package.json and tsconfig.json files. Set the module's
`template: typescript` in module.laoban.yaml, declare internal dependencies
in `links`, `devLinks` and `peerLinks`, and put external dependency ranges or
module-specific manifest overrides under `contributions: {package.json: ...}`.
The common template owns development exports, normal build/test scripts and
publication settings; module contributions supply additional exports, binaries
or specialised scripts. The `projectOffset` variable supplies the relative
path from a module to the owning project root, so the same template works
at different depths. The authored language is retained for metadata-only
inspection commands.

Edit the template or module metadata, then run `pnpm laoban admin update`.
Review and commit generated files as well as authored changes: checked-in
manifests are required to bootstrap `pnpm install` from a fresh clone.

## Publishing Laoban

### Inspect release history

```powershell
laoban release history
laoban release show 2.4.0
laoban release changes
laoban release changes --since 2.3.0
laoban release patch 300
laoban release changes --since 2.3.0 --prompt --clip
```

These read-only commands use local Git history and `v<SemVer>` tags (annotated or
lightweight); they do not fetch tags, contact npm or change the working tree.
They also work in Git repositories without Laoban configuration. History lists
all local release tags, including other branches. Changes compares HEAD with the
nearest reachable release; show compares a specific release with its nearest
strictly ancestral release (same-revision aliases are not earlier code). With
multiple equally recent ancestors, the most recently dated tag is selected
and the alternatives are reported; use an explicit ancestral `--since` to
choose a different boundary. Without a previous tag, all available ancestral
commits are included. Shallow history is flagged as incomplete.

Patch lookup identifies commits by recorded patch numbers, reports all
containing local releases and their earliest ancestral tags, and distinguishes
unreleased commits from missing metadata. Local tags establish source
membership, not registry visibility or whether a later commit reverted a
change. Historical deliveries may not have patch numbers or ZIP names;
ordinary commits are also included in every change range. Missing ZIP names
or patch numbers may be recovered from retained receive/commit session evidence
for the exact integrated Git revision of a delivery. Git trailers take
precedence; JSON reports recovered values separately in `sessionProvenance`
with the observed session IDs. No subject matching, fallback session counter,
verification-only record or conflicting evidence is used to manufacture an
attribution. Failed post-integration checks do not remove a committed delivery
from a release. Pruning sessions may remove recovered information; all Git
commits remain. The release commands do not modify session history, tags or Git
commits.

Use `--json` for complete structured records and full commit messages.
`release changes --prompt --clip` copies the range as AI drafting evidence,
including commits without delivery trailers. It does not prepare a delivery;
use `release notes prepare` for the downloadable ZIP workflow below.
Uncommitted changes are excluded and flagged.

### Prepare and review release notes

```powershell
laoban release notes prepare
laoban release notes prepare --version 2.5.0 --since 2.4.0 --json
```

Prepare defaults to the intended version in the root `.laoban/version.yaml`;
use `--version` to override it. It reuses `release changes` to capture the
committed range at HEAD, including full messages, available patch/ZIP provenance,
baseline alternatives and history warnings. `--since` selects an ancestral
baseline. Fetch version tags first if needed.

The ordinary command creates the existing source review ZIP, includes the
configured task context and release evidence in its AI handover, and copies
the complete prompt automatically. Follow the instructions on screen: paste
the prompt into your AI conversation and attach the review ZIP. The prompt's
**Delivery requirements** explicitly request an actual downloadable
`laoban-release-notes-<version>.zip` with a download link, containing the
normal three Laoban delivery files and changing only
`docs/releases/<version>.md` (UTF-8, LF). Uncertainties and outstanding
review items belong in the notes themselves, not just in the AI response.
Inline Markdown, code blocks and standalone Markdown files are not the
delivery. Review the downloaded ZIP and run `laoban patch receive` when
satisfied. The notes are ordinary versioned Markdown for later documentation
and GitHub releases.
If clipboard access fails, copy the printed prompt manually or use the copy
in the review ZIP. No `--clip` flag is needed.

The JSON option returns the exact underlying evidence, including the intended
version, revision and destination path, without creating a review ZIP or
automatically copying a prompt. It also works in a plain Git repository with
`--version`. Preparing a delivery needs the same explicitly named Laoban
project and task context as the existing handover workflow. The
release-notes thread ID is `releases`, using its existing title if present.
Preparation does not change release notes, version configuration, Git tags
or publication state, and no AI service is called.

### One release version

The single release source is the authored `.laoban/version.yaml`, committed
to Git and included in review ZIPs and initialised demos:

```yaml
version: 2.0.0-alpha.1
alpha: 1
beta: 0
rc: 0
```

The counters record the highest allocated number in each stage for the
current numeric version. The current string is exposed as `${version}` and
the derived `${releaseTag}` is `next` for prereleases and `latest` otherwise.
The workspace template manages `pnpm-workspace.yaml` as well as package.json.
Its top-level `tag` uses the same variable because pnpm 11.25 uses that
setting for publication rather than the manifest's `publishConfig.tag`.
The counters are internal. The private workspace root package.json displays
that version; module development manifests retain `0.0.0` and `workspace:*`,
without a release-specific publication tag. Preparation derives the tag in
`dist/package.json` from the release version when no explicit tag is supplied.

```powershell
pnpm laoban admin update --alpha --dry-run
pnpm laoban admin update --alpha
pnpm laoban admin update --beta
pnpm laoban admin update --rc
pnpm laoban admin update --release
pnpm laoban admin update --minor --alpha
pnpm laoban admin update --patch
pnpm laoban admin update --major
pnpm laoban admin update --set-version 2.0.0-alpha.10
```

A stage may be selected in any order, including returning to alpha after beta.
Its previous high-water mark increments; the other counters are retained.
A stage selected from a stable version targets the next minor by default.
`--patch`, `--minor`, and `--major` bump the numeric base, reset counters
and produce a stable version unless combined with one stage option.
`--release` removes the prerelease/build suffix without changing the base
or counters. Exact `--set-version` preserves same-base high-water marks
and raises the applicable counter to at least the specified suffix; a new
base starts fresh. Explicit exact versions may move backwards: npm enforces
publication uniqueness, not update.

Version options apply to the whole project, even inside a module. Select
at most one numeric bump and one stage, or just --release or --set-version.
Selectors cannot be combined with version changes. Plain update never bumps.
Unversioned projects can initialise version.yaml with --set-version (bumps
start from 0.0.0). Only version.yaml is read; there is no legacy fallback.
Dry-run performs the same preflight without writing. The version file and
all managed templates are preflighted before writing; subsequent filesystem
errors are not transaction rollback.

### Root template

In .laoban/laoban.yaml:

```yaml
templates: templates
template: workspace
```

The root template uses the same generation library as module templates.
For example .laoban/templates/workspace/template.yaml:

```yaml
language: typescript
files:
  - file: package.json
    template: dollarsBrace
```

Use `"${version}"` in the source JSON or the structured injection
facility. Root generation runs at workspace scope, including for a project
without modules; normal updates from inside one module do not rewrite the
root. The root does not enter the module graph. Do not combine a root template
with a module marker at the project root. Edit the template rather than the
generated root package.json.

### Prepare and publish

```powershell
pnpm laoban publish --dry-run
pnpm laoban preparePublish --build --dry-run
pnpm laoban publishPackages --build --dry-run
pnpm laoban verifyPublish --build --dry-run
pnpm laoban publish
# Later, after registry propagation:
pnpm laoban verifyPublish
```

Select the version separately (e.g. `pnpm laoban admin update --alpha`). Publication
never bumps or resets it. Run from the project checkout on a branch with an
`origin` remote. Before quality metrics, compilation or tests, the common
bundle checks that Git can push the current branch, fetches only tags in the
`v*` namespace without forcing updates, and refuses an existing `v${version}`.
Moving `laoban/thread/*` tags are local development markers and must not be
fetched or overwritten by release preflight. The release policy requires main or master,
a resolved index and a configured Git committer. The initial push is a dry
run; it does not run pre-push hooks or guarantee that the later push will
succeed. The initial check permits uncommitted changes and local commits
ahead of origin. After preflight, the bundle invokes the language's full
preparation, then stages all
non-ignored changes, commits if necessary and pushes HEAD to origin. Review
`git status` first: publication explicitly includes outstanding changes.
The language's upload hook then publishes the prepared artifacts. The common
bundle creates and pushes an annotated `v${version}` tag, then invokes
language-specific cleanup. A failed upload retains dist and may have pushed
a commit or uploaded some packages; do not blindly retry partially published
versions.

Registry verification is deliberately independent of publication. npmjs may
take several minutes to expose newly uploaded versions. Run `verifyPublish`
later (for example, after five or ten minutes) to check each publish-enabled
exact package/version using `npm view --prefer-online`. Each module makes one
query, with a ten-second per-fetch timeout and no automatic retry. Each query
records its own session log, status and profile. This checks exact version
visibility, not the distribution tag or a complete consumer installation.
A verification failure does not affect the publication session, tag or cleanup.

TypeScript preparation runs update and the full `check --build` (which runs the project's `initEnvironment`)
in order (including compile and test), then prepares publication manifests.
The separate child check invocation is a hard failure boundary even though
the ordinary test step is soft-failing to allow metrics output. Upload does
not compile again. TypeScript and React remove dist after a successful tag
push. `preparePublish --build` is independently useful for inspecting or
packing artifacts without publishing or committing. `publishPackages` is
the low-level upload hook, not the full release command.
Run `pnpm laoban verifyPublish` independently to check an existing
release without uploading or changing Git. By default it lists only packages
that are not visible (an explicit npm E404) or have unknown status (other
registry errors), followed by totals and the session ID. A 404 is not proof
of absence: npm visibility may lag or be affected by access controls.

```powershell
pnpm laoban verifyPublish --build
pnpm laoban verifyPublish --build --full
pnpm laoban verifyPublish --build --json
pnpm laoban verifyPublish --build --version 2.0.0
pnpm laoban verifyPublish --build --version 2.0.0-alpha.3 --json
```

`--version` selects an exact SemVer instead of the current version. It uses
the same script argument mechanism as release recovery and does not modify
`version.yaml`, counters, Git, generated manifests or dist. The query still
uses the current selection of publish-enabled modules: it does not discover
old package names or packages removed from the project since that release.

`--full` includes published packages; `--json` emits all selected results,
including the exact release version, session, totals and per-package status
(`published`, `not-visible` or `unknown`). Any non-visible or unknown package
still makes verification fail. Publish-disabled modules are not queried.
Detailed npm output remains in the ordinary per-package session logs.
Projects with older publication bundles should adopt the updated
`npm-verify:npm view ... --json ...` command: plain shell failures can be
reported as unknown but do not supply a trustworthy structured E404 outcome.
An explicit historical `--version` fails before contacting the registry if
the configured verification command ignores that version.
Dry runs never contact the registry and retain their existing plan output.
For each publish-enabled module, `npm-prepare:${version}` writes
an independent manifest to dist/package.json, copies module documentation,
and validates concrete compiled entry points. `workspace:*` becomes the exact
release version; `workspace:^` and `workspace:~` become release-version ranges.
Other workspace specifications are rejected rather than guessing. All
published workspace dependencies are assumed to belong to the same coordinated
release. External dependency versions are unchanged. Development exports
and build/test scripts are removed, and dist-relative entry points, binaries
and file allowlists are rebased to the artifact root. The root remains private.
Native pnpm uses `publishConfig.directory: dist` and `linkDirectory: false`
so the release artifact is independent of source-based development.
For pnpm, module-level dependency ranges and the lockfile remain stable
across release bumps, including transitions between stable and prerelease
releases. Only the workspace's managed root files and version state change.

`publishPackages` validates Git once at workspace scope (clean working tree,
master/main, and HEAD equal to the remote branch), then invokes native
`pnpm publish --ignore-scripts --no-git-checks` in dependency order. Publication defaults to enabled: omit `publish` or set
`publish: true` in module metadata. Set `publish: false` for test-only or
experimental modules; they still participate in full compilation and testing.
Enabled packages must also be non-private. The init examples explicitly
set `publish: false` and keep their manifests private. The default npm distribution tag
is derived from the release version in the workspace configuration and prepared artifact, not in module development manifests. `preparePublish` does
not publish or require credentials. Dry runs never read a token or contact
the registry. Publication is explicit and may partially succeed. Rerun
`publishPackages --build --session <original-session-id>` with the original prepared artifacts to resume:
exact versions already visible in npm are treated as successful prerequisites;
only missing versions are uploaded. This checks version identity, not tarball
byte equality. Other registry errors fail the step.
Standalone upload and tagging recovery require the original release session
(`tagRelease --build --session <original-session-id>` for a missing tag).
Before running any recovery command, Laoban checks that HEAD matches the clean
release commit recorded at the start of the original upload invocation, not the
outer publish's pre-commit HEAD. A missing or ambiguous record, or a different
HEAD, stops recovery with an explanation. For independent preparation, an upload
may instead reference a successful `preparePublish` session that started and
ended on the same clean commit. Dry runs and normal full publication are unchanged.
This is a revision check, not an artifact-integrity or registry-state check.

If publication was interrupted (for example, the terminal was closed before
a failure report or final result could be written), use the session ID printed
at the start of the release:

```powershell
pnpm laoban publish --recover --session <original-session-id>
```

This is a read-only inspection, not a resume command. It reads the original
session's plan, command journal and nested upload result, rather than planning
against the current checkout. It distinguishes completed, failed, started
without a recorded completion and unobserved operations. An unobserved step
is not proof it never ran. When the nested upload completed successfully, even
if the outer command did not finish recording, the advice is to inspect tags
rather than upload again. The recorded release SHA and current HEAD are
compared before an upload or tag retry is suggested. If the active marker
remains, it may be stale; confirm the process and its children have stopped
before retrying. Older sessions without usable phase evidence get conservative
inspection guidance, not a guessed recovery sequence.

Actual publication invocations always record session metadata, plans, command
events and final results when possible, even if optional recording is disabled
for everyday scripts. This is the existing session storage, not a separate
release database. Recovery inspection writes no new execution session and
never contacts the registry, commits, uploads, tags, or cleans artifacts.

The release tag
is distinct from the configured npm distribution tag.

Supply `NPM_TOKEN` from the publishing process environment. The optional
per-module `.env` is read only when that variable is unset; absent or empty
means use normal pnpm authentication. No token is inserted into a command or
manifest. The transient trusted auth configuration contains a literal
environment-variable reference, never its value.
The demo templates generate an ignored, create-if-missing `.env` with an
empty token placeholder and keep their packages private by default. The
published package allowlists exclude .env, tests, source and local reports.

### Command packages

The CLI is the application composition point. Independently testable command families
live in `modules/commands/*` and register their declarations through the
`@laoban/cli-transport` port. A command package depends on capabilities and narrow
injected services, never on `@laoban/cli`. Shared presentation, diagnostics and
observation options live in `@laoban/command-support`, which has only errors and observability as runtime dependencies. Commander is test-only; the support library does not depend on workspace discovery, sessions or any command family.

History commands (`admin status`, `profile`, `metrics`, `sessions`) are implemented
by `@laoban/command-history`. Their file-backed integration tests exercise the real
Commander parser with the family alone. The root CLI retains end-to-end tests of
composition, nested sessions and report-producing scripts. Both suites share the
test-only in-process Commander fixture in `modules/commands/support/test-support`.

Run from source (without building):

```sh
pnpm --filter @laoban/command-history test
pnpm --filter @laoban/command-support test
```

The managed workspace template discovers command packages automatically. Their
`module.laoban.yaml` links drive make selection. A history-only edit selects the
history package and its downstream consumer (the CLI); an unrelated command edit
need not run the history suite. This is ordinary dependency-graph impact selection,
not a special test exclusion.

### Migration diagnostics

Inspect a Laoban 1 project before migration, or a mixed V1/V2 project, without
writing any files:

```sh
laoban admin migration status
laoban admin migration status --diagnostics
laoban admin migration status --full
laoban admin migration status --json
```

The status is derived from the filesystem. Use `--diagnostics` for errors,
warnings and suggested actions without the full inventory. Use `--directory` to start from
another directory. See the [inspection command documentation](modules/commands/inspect/README.md#migration-status-laoban-1-to-laoban-2)
for discovery scope, state definitions and diagnostics.

To migrate a V1 project in one command, first preview the whole plan:

```powershell
laoban admin migration all -d path/to/project --dry-run --full --clip
laoban admin migration all -d path/to/project
```

This converts descriptors, templates, project configuration and package manager
metadata, establishes the project name and missing task/delivery configuration,
then generates managed files and reports the resulting migration status.
It does not install dependencies, execute scripts or delete legacy files.
Review the diagnostics before installing and testing. See the
[complete migration command](modules/commands/migration/README.md#migrate-in-one-command)
for options and safety guarantees.

For an already migrated project, use `laoban admin migration development --dry-run`
then `laoban admin migration development` to repair missing AI delivery and task
configuration without reconverting managed files. Existing authored files and
project names are retained.

After installing and checking the migrated project, use
`laoban admin migration complete --dry-run` and then
`laoban admin migration complete` to remove converted legacy metadata,
old lockfiles, legacy reports and generated cache/report directories.
The command validates before removal and leaves Git uncommitted; review the
[completion contract](modules/commands/migration/README.md#complete-migration)
and run `laoban check` again afterwards.

## Qualitative technical debt

Maintain the review vocabulary in `.laoban/debt-types.yaml` and known
findings in `.laoban/debt.yaml`. Types can inherit shared definitions using
`parents`; project overrides can mark a type out of scope without deleting
its findings. Findings are grouped by declared components.

```powershell
laoban admin debt
laoban admin debt --component execution --type architecture
laoban admin debt --summary
laoban admin debt --include-out-of-scope
laoban admin debt types
laoban admin debt --json
laoban admin debt --json --clip
```

The JSON view includes effective type descriptions and selected findings for
human or AI reviewers. `debt types` lists the effective vocabulary including
deferred types; add `--json` for structured output. Commands validate the
authored knowledge and never change files. An empty inventory represents no
recorded findings, not an assertion that the project is debt-free.
