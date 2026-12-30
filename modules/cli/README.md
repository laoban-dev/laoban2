# @laoban/cli

Application composition and command-line presentation. Commander is isolated in the `@laoban/cli-commander` adapter. The application registers portable command descriptions and handlers with the `@laoban/cli-transport` port. Only the executable selects the actual adapter. The same command registration can be tested using the memory adapter.

```sh
pnpm run laoban --help
pnpm run laoban admin zip --help
pnpm run laoban admin zip
pnpm run laoban admin zip --directory demos/typescript
pnpm run laoban admin zip --metrics --profile --debug
pnpm run laoban --focus files zip --metrics --profile
pnpm run laoban admin systems
```

The ZIP command archives the enclosing Git working tree, not just the invocation directory; it prints the published archive path. Uncommitted selected ordinary files are included. Git must be installed.

## Version information

Run `laoban version` (also `laoban --version` or `laoban -V`) from any
directory, including outside a project. It reports the Laoban version (or
`locally` when no release manifest is available), Node.js, V8, OS, architecture,
pnpm and the nearest project's name and version if available. Missing or broken
project configuration is reported without suppressing the runtime versions or
failing the command. Add `--clip` to copy the report for troubleshooting.

## Global output options

```sh
pnpm laoban --clip admin architecture --summary
pnpm laoban admin metrics --json --clip
pnpm laoban check --clip
```

`--clip` is a global stdout tee. It can precede or follow any command, and is
applied once per invocation, after the command and its observation summaries
finish. Normal output streams immediately. The clipboard receives exactly
the displayed UTF-8 stdout (including streamed script output, help and JSON).
Stderr stays separate; script output already directed to stdout remains part
of the report. Nonzero exits with some stdout still copy that output, while
an invocation without stdout never overwrites the clipboard. Clipboard
failure is reported on stderr and makes an otherwise successful invocation
fail; it does not undo command side effects or hide the primary error.
Use `--` before script arguments that literally contain `--clip`.

On Windows this uses the native PowerShell clipboard adapter, on macOS
`pbcopy`, and on Linux `wl-copy` or `xclip`. Only clipped invocations buffer
stdout in memory; the clipboard is text, not a binary archive format.

## Observability

These global options can also precede or follow a command:

- `--metrics`: attempts, failure counts, visited/ignored directories, ignored files, zipped files.
- `--profile`: elapsed stage durations, summarized in milliseconds.
- `--debug`: diagnostic messages.
- `--focus <systems>`: restrict enabled observers to comma-separated systems. Does not enable them. Currently `config`, `files`, `module-graph`, `modules`, `scripts`, `variables` and `zip` (also the corresponding `laoban:` prefixes); unknown names fail before running the command. List available systems with `admin systems`.

Metrics names: `zip`, `zip.failure`, `zip.files.zipped`, `files.directories.visited`, `files.directories.ignored`, `files.ignored`. The failure counter appears only if incremented. Directory counts describe walker decisions, not files inside pruned subtrees. Profile stages: `zip.total`, `zip.write`, `files.walk`, `files.read`, `files.read.file`. Timings are cumulative and nested; do not add them to calculate wall-clock time.

Observations are per invocation and printed after the command even when it fails. Without options the archive path remains the sole normal output. Parser errors and help are handled before running command actions. These flags control runtime instrumentation, not persisted per-commit project quality metrics or the independent authored status/profile history.

Use `pnpm --filter '@laoban/cli' test` without building. The integration tests are grouped into small
independently schedulable `test/*.test.mjs` files. Shared fixture modules live
in `test-support/`, outside Node's automatic test discovery. Keep slow
scenarios in separate files so the native `--test-concurrency` setting can
distribute them across processes. No custom runner is required.

## Module and component inspection

```sh
pnpm run laoban admin modules
pnpm run laoban admin components
pnpm run laoban admin modules --directory demos/typescript
pnpm run laoban admin modules -c '^foundation$' -m 'graph'
pnpm run laoban admin modules --folder '^modules/utils/'
pnpm run laoban admin components --project '^laoban$' --json
pnpm run laoban admin modules --metrics --profile --focus files,modules
```

The nearest ancestor containing `.laoban` owns the workspace. Nested working areas own their own modules and are not implicitly traversed. `--directory` specifies an existing directory instead of the current working directory; neither command changes process cwd. `--module/-m`, `--component/-c`, `--project` and `--folder` are case-sensitive JavaScript regex selectors and intersect. Folder matching uses workspace-relative forward-slash paths.

Modules display project, component and member rows with descriptions, language and relative directory. Components display component counts and sorted distinct known languages of the selected modules instead of individual module rows. Both offer `--json`: an absolute root and project object (name, description, directory, shared, components, projects). Components include name (null if unassigned), description, languages and moduleCount; only the modules command includes member metadata. The project remains visible with no matching modules. Recursive child projects are deferred and a warning explains when declared references are not traversed.

Warnings and expected failures go to stderr; malformed modules and duplicate names are validated before filtering. No partial listing is produced for invalid configuration. Without optional observability output, JSON is machine-readable. The `files` system observes `modules.load` (including failures); the `modules` system observes `modules.select` and reports selected counts in debug mode.

Effective module knowledge is available through separate strict inspection commands. Script execution remains a future phase.

## Module dependency graph

```sh
pnpm run laoban admin module-graph
pnpm run laoban admin module-graph --no-reduction
pnpm run laoban admin module-graph --json -m '^@laoban/cli$'
pnpm run laoban admin module-graph --metrics --profile --focus module-graph
```

The graph supports the same directory and module/component/project/folder selectors as module listing. Default output is transitively reduced; `--no-reduction` retains redundant direct edges. An arrow goes from the dependant to its prerequisite. Labels `links`, `devLinks`, and `peerLinks` are retained on a single edge per target. Validation sees the entire acquired workspace before selection; isolated modules are included. A selector narrows displayed source modules, not graph topology; their targets can remain unselected. Reduction uses all dependency categories together and does not modify authored module knowledge.

Cycles are reported as sorted strongly connected components with actual internal labelled edges, even if a filter hides every cyclic vertex. Self-links appear as singleton components; blocked but noncyclic nodes do not. Inspection succeeds if cycles exist, skipping reduction with a warning unless `--no-reduction` was explicitly selected. Unknown endpoints and duplicate names fail with no partial graph output.

JSON: `root`, `moduleCount`, `selectedModuleCount`, `modules`, and `cycles`. Module records contain the name, owning project, project directory, module directory/file, component/language/description and dependencies (target and kinds). Cycle records contain member names and actual internal edges (source, target, kinds). Paths are workspace-relative with forward slashes (root absolute). Diagnostics go to stderr; omit optional metrics/debug/profile for machine-readable JSON alone.

`--focus files` observes `module-graph.load`; `--focus module-graph` observes `module-graph.construct`. Like the other inspection commands, this runs no project scripts. Recursive project discovery remains deferred. Graph construction does not depend on effective module knowledge.

## Architecture inspection

```sh
pnpm laoban admin architecture
pnpm laoban admin architecture --by module
pnpm laoban admin architecture --by defect
pnpm laoban admin architecture --by component --summary
pnpm laoban admin architecture --by defect --summary
pnpm laoban admin architecture --json
pnpm laoban admin metrics check --json
pnpm laoban admin metrics ratchet --initial
pnpm laoban admin metrics ratchet --tighten
pnpm laoban admin metrics ratchet --force
```

The default report groups failures by declared component and then module, with
counts and module-relative source locations (the module directory appears in
its heading). `--by module` groups directly by module; `--by defect` groups by
policy and defect code, then by module. Groups with the most violations appear
first; ties are ordered by name. Workspace-level findings and unassigned
modules are retained explicitly. Approved exceptions are separate from failures.

`--summary` shows a count matrix for component or module grouping, with a
column for each defect observed in the workspace, zeros where the group has no
such violations, row totals and a grand total. Columns are sorted by
policy/defect identity; identical defect codes from different policies are
qualified by policy. Zero-only columns are omitted for compactness.
`--by defect --summary` remains a list of defect totals. These
options affect presentation only: the complete checked workspace and enforcement
exit status remain the same. `--json` returns structured findings and, for
metrics.yaml projects, per-scope measurements and decisions. It cannot be
combined with the text presentation options. The ratchet commands modify
only explicit baselines; check and report views are read-only.

## Configuration inspection

```sh
pnpm run laoban admin config tree
pnpm run laoban admin config tree --json --no-reduction
pnpm run laoban admin config view --stage fragments
pnpm run laoban admin config view --stage canonical
pnpm run laoban admin config view --stage merged --context context.yaml
pnpm run laoban admin config view --stage effective --context context.yaml --json
```

The tree defaults to transitive reduction, preserving the original parent-list order; use `--no-reduction` for every authored edge. Cycles are visible and cause reduction to be skipped with a warning. Neither tree nor fragments validates scripts. The canonical stage (default) validates every acquired fragment and rejects cycles, even in excluded parents. Merged and effective views require an explicit evaluation dictionary for language-dependent contributions; without `--context` the dictionary is empty. Merged shows incomplete definitions; effective checks their final description, nonempty steps, dependency names and cycles. Neither expands script references nor runs a command.

Both commands accept `--directory` (existing start directory), `--file` (explicit root file relative to start), and `--json`. Context paths are relative to the start directory, not the declaring fragment. Names are relative to the root configuration's workspace when possible; external names are absolute. Non-JSON structured views are YAML. Warnings and errors go to stderr. The `config` observation system measures `config.acquire` and `config.canonical`; omit metrics, debug and profile when consuming JSON.

See [configuration discovery](../config/contributions/README.md) for the stage contracts.

## Effective module knowledge

```sh
pnpm run laoban admin variables
pnpm run laoban admin variables --directory demos/typescript -m '^hello$' --full
pnpm run laoban admin variables -c '^foundation$' --json
pnpm run laoban admin scripts --directory demos/typescript -m '^hello$'
pnpm run laoban admin scripts --directory demos/typescript --json
```

`admin variables` ports the Haskell variable inspector. It uses actual per-module dictionaries rather than a context file. The default view omits bulky module links/templates, but preserves declared properties and arbitrary module flags; `--full` shows the entire dictionary. `admin scripts` is an additional development inspector for complete effective definitions per selected module. It does not evaluate step guards, expand script references or execute scripts. Both commands use the same prepared workspace and module context construction.

Both support the existing `--directory`, `--module/-m`, `--component/-c`, `--project`, `--folder`, and `--json` options. Unlike metadata-only listing, they require the nearest workspace's complete root configuration. Validation precedes selection; guard evaluation is limited to selected modules and cannot change component membership summaries. A script resolution error can fail scripts inspection without affecting variables inspection. JSON has `root` and `modules`; entries contain `name`, `directory` and either `variables` or `scripts`. No partial output is emitted on error. Human output uses indented YAML per module.

Use `--focus files` for `variables.load` or `scripts.load`, `--focus variables` for `variables.construct`, and `--focus scripts` for `scripts.resolve`. Diagnostics go to stderr; omit optional observations for machine-readable JSON. See [module knowledge](../config/modules/README.md#module-knowledge).

## Running configured scripts

```sh
pnpm run laoban check --directory demos/typescript --dry-run
pnpm run laoban check --directory demos/typescript -g
pnpm run laoban check --directory demos/typescript --plan expanded --json
pnpm run laoban check --directory demos/typescript --plan normalised --no-reduction --json
pnpm run laoban script pwd --directory demos/typescript -m '^hello$'
pnpm run laoban run "file:listDir(.)" --directory demos/typescript
pnpm run laoban check --directory demos/typescript --show-command
```

Unrecognised built-in command names are looked up as configured scripts; they are not executed as shell commands. Use `script <name>` to invoke a configuration name that collides with a built-in. Use `run <command>` for an ad-hoc command (quote the whole command). Subsequent positional arguments are exposed as `args` and `args0`, `args1`, etc., in the evaluation dictionary; they are not automatically appended to a shell command. Use `--` to pass arguments that look like CLI options.

From inside a module, the default selection is the innermost containing module. Use `--all/-a` to remove that restriction. Regex selectors intersect. Module-linked prerequisites may be pulled in even if they do not match selection.

- `--make` (default), `--build` or `--failing`: mutually exclusive invocation intent, available as the typed `options.mode` in all commands, guards and composed references. Neither flag is forwarded to the shell. `options.clean` is false until clean validation is wired. Build retains native compiler caches.
- `--dry-run/-d` (also `--dryRun`): print the resolved commands without running anything.
- `--generational-plan/-g`: show the prerequisite-first groups.
- `--plan expanded`: inspect candidates, skip reasons and labelled edges before contraction.
- `--plan normalised`: inspect the executable graph after skip contraction and optional transitive reduction. `--no-reduction` retains redundant edges.
- `--json`: structured plan output, including stable invocation-local IDs, nodes, edges and (for normalised plans) skipped candidates and generations.
- `--show-command/-s`: print directory and resolved command before running it.
- `--verbose`: show full live/replayed output during check, compile or test; by default these scripts print a compact summary, keep detailed output in the session logs and write a Markdown failure report on failure.

Planning finishes before execution. Real execution uses a local pull worker pool (available logical CPUs by default). A hard failure blocks dependent instances; independent instances still run. A soft failure (`stopOnError: false`) releases dependants but still causes a nonzero invocation exit. Laoban diagnostics go to stderr. Child stdout and stderr are combined into each session log and presented on stdout for ordinary scripts and verbose validation. Output is streamed into logs; stdin is closed.

Use `--metrics --profile --debug --focus scripts` to observe invocation stages. Omit observation flags for machine-readable JSON. Session logs are persisted (see below); commands with effective `status: true` also append durable status and profile records. Use the administrative status/profile queries below; recursive project composition is deferred. An active module-scoped `make: true` step skips unaffected modules in make mode; build bypasses impact filtering. Workspace-scoped steps must not use that shorthand.

TypeScript's compile and test are workspace-scoped native pnpm operations. Check runs them in succession. Laoban’s own tests run against source; the standalone demo consumes its emitted artifacts. Both compile and test use the same native pnpm directory filters for the intersection of selected modules and the validation set (all selected modules in build mode). When a single compatible group validates the entire project, commands are unfiltered: `pnpm -r run build` and `pnpm -r --if-present run test`. Empty validation sets skip both. Make excludes unchanged prerequisites; their compiled artifacts must already exist if needed. Use an unfiltered build after removing dist directories. The module/component/project/folder selectors and ordinary script semantics remain intact; linked prerequisites can enter as before. JSON plans and session plan metadata include `options` and `impact`.

Make uses the union of staged, unstaged and non-ignored untracked paths relative to the project. When that is empty it compares HEAD with its first parent. Missing Git/history (including a first commit with no parent), shared/unowned files, removed modules and an invalid dependency graph conservatively select all modules. The graph ripple follows links/devLinks, not peerLinks; it includes changed modules and their transitive consumers, not unchanged prerequisites. This is a Git-change baseline, not a last-successful-build cache.

`--failing` uses the existing status history instead of Git. A named script retries only modules whose latest observed session for an active leaf script contains a false status. For `check`, this is the union of failed compile and test modules: both phases run on that set. For `test`, compile-only failures do not qualify. A later successful session (including a standalone invocation) naturally takes precedence; warnings, missing status, removed modules and workspace-only failures do not select modules. Historical ownership is matched by project and module name, not working directory. Current CLI selectors and guards still apply. No consumers or prerequisites are added, but explicit links ordering is retained between selected modules. Execution and result extraction use the normal mechanisms; no retry file, test-runner-specific switch or special status writes are needed. Empty retry selection succeeds without allocating a session. Ad-hoc `run` is not eligible because different commands share the same history script name.

```powershell
pnpm laoban check --make --dry-run --debug --focus scripts
pnpm laoban test --build --dry-run
pnpm laoban check --failing --dry-run
pnpm laoban test --failing
pnpm laoban test --build -m '^@laoban/errors$'
```

The debug line explains the baseline and directly changed/affected counts, or the reason for full validation and total workspace modules required. The JSON plan exposes the corresponding names and reason; full validation does not claim that all modules changed. A null changed list means attribution is unavailable. For an authored module-scoped command, set `make: true` to opt into the same impact set; use `linksOrder: true` if module dependency ordering is required.

Use `linksOrder: reverse` on a script or concrete module or partitionable workspace step to run dependants before their dependencies (for example, when removing published packages). This includes links, devLinks and peerLinks, exactly like forward ordering. A filtered selection also brings in the required transitive dependants, including those outside the filters; `--failing` remains an exact selection. Independent modules may still run concurrently. Script step prerequisites and singleton ordering are unchanged.

Override all concrete module steps, including nested and ad-hoc commands, and workspace steps that opt into command or profile partitioning, with `--links-order forward|reverse|none`. The CLI override takes precedence over authored defaults and step values; it does not change unpartitioned workspace steps. Without the flag, authored policies apply. Preview destructive operations with `--dry-run --full` or `--generational-plan` first.

The expanded plan view also respects `--no-reduction`; reduction of that view is diagnostic only and never feeds execution. Normalised JSON plans include `singletons`, the IDs of all effectively exclusive runnable nodes, independently of their authored `singleton` flags. Guard skip provenance remains available in `skipped`.


## Control local workers

```sh
pnpm run laoban check --workers 4
pnpm run laoban check -w 4 --show-command
```

The optional machine-local `.laoban/config.yaml` contains:

```yaml
localWorkers: 20
pnpmWorkspaceConcurrency: 8
nodeTestConcurrency: 2
isolatedNodeTestConcurrency: 10
```

`localWorkers` controls the Laoban DAG scheduler; `--workers` overrides
it. The legacy `local: {workers: 4}` form is also accepted. The other
settings limit native pnpm package concurrency and Node test-file
concurrency within each package respectively. The optional isolated Node
limit replaces the normal Node limit only for historical outliers isolated
by profile partitioning; it does not change Jest or ordinary singletons.
They multiply; neither is
a global process budget. If omitted, pnpm and Node retain their native
defaults. All counts must be positive safe integers.

The file is read only at the invocation workspace root and ignored by Git.
Script previews validate it and display the same rendered commands as real
execution without allocating a session. The effective values are available
under the reserved `runtime` template object. The TypeScript bundle uses
`pnpm --workspace-concurrency=N ...` and forwards `--test-concurrency=N`
after `pnpm ... run test` using normal pnpm argument forwarding. Test scripts
must accept the forwarded flag before any positional test filenames (the
bundled Node scripts use automatic discovery).

Import both guarded runner bundles in `.laoban/laoban.yaml`. Choose the
project's default independently of its language:

```yaml
parents:
  - bundles/common
  - bundles/typescript
  - bundles/node-test
  - bundles/jest
properties:
  testRunner: node
```

A module overrides the default by adding `testRunner: jest` (or
`testRunner: node`) at the top level of its `module.laoban.yaml`.
Each runner's inheritance guard chooses its own variables; importing
both does not run both. The TypeScript bundle owns the common pnpm
command, report lifecycle and result archive. Separate runner groups
receive separate filters and extraction queries; it may also partition
compile commands.

**Node:** package test scripts use `node --test` and the existing JSON
reporter. Laoban forwards `--test-rerun-failures=.node-test-state.json`
on every managed run (requires Node 24.7+). Normal make/build clears this
state in each selected module before the native command, so all tests run.
Failure mode preserves the state, allowing Node to skip previously
successful tests inside failing modules. The state is git-ignored,
independent of archived results and Laoban's ordinary status/profile.
If missing (for instance after upgrading or deleting it), Node runs the
selected module's tests normally and records new state. Tests whose
source identity changes may run again. Direct pnpm test scripts without
the flag do not update this state.

**Jest:** each package can use `"test": "jest"` (or existing Jest
arguments/configuration). Its bundle supplies
`--json --outputFile=test-results.json` and a jq-lite report query;
`--onlyFailures --passWithNoTests` is added only in failing mode.
Jest uses its own cache and may rerun other tests in a failed test file.
With no cached failing files the retry is a successful zero-suite run
without a fabricated suite duration. Use normal make/build to revalidate
if its cache is unavailable. Jest is installed by the consuming workspace,
not Laoban.

Counts are the native runner's most recent report: Node includes cached
passing tests as passes even when their bodies did not run; Jest reports
the tests in the files it actually reran. A successful retry updates ordinary module status and removes it
from the next failure-only selection. Other runners can supply guarded
variables or their own script definitions without changing the CLI.

Workers pull dependency-ready work immediately, independent of generations.
The native workspace commands are individual tasks in the Laoban scheduler.
Runtime-exclusive tasks stream live; other tasks replay logs without
interleaving. Scripts debug output includes each concurrency limit, and
the session metadata records effective native settings.

### Session logs

Real invocations record under `.laoban/sessions/<id>/`. By default `session.json`, `result.json` and one authoritative log per dispatched instance are written. Optional machine-local `session.plan` and `session.events` record the normalised plan and JSONL events. Each completed instance also projects its log into the working directory’s `.log`: first publication replaces, subsequent ones append. Use `--debug --focus scripts` to locate the session ID. Normalised JSON planning includes expected log paths without writing files. See [session recording](../capabilities/session/README.md).

Before allocating a real session or running any commands, the CLI captures
the enclosing Git repository's HEAD SHA, full commit message and worktree
state in `session.json` under `invocation.metadata.git`. The same metadata
object records the command name and explicitly supplied selection flags.
For example, its Git object is:

```json
{
  "kind": "repository",
  "commitSha": "0123456789abcdef0123456789abcdef01234567",
  "commitMessage": "Improve test reporting\n\nPreserve historical metrics.\n",
  "dirty": true,
  "changedFiles": ["modules/cli/src/index.ts"]
}
```

Paths are repository-relative, unique and sorted; staged, unstaged, deleted
and untracked non-ignored files count. A rename includes both endpoints.
The clean make baseline (last commit) does not mark a session dirty.
The snapshot is best-effort at session start, not an atomic Git/worktree
transaction. Git is optional: absent Git produces `kind: unavailable`, and
an unborn repository has null commit fields. Neither prevents execution.
Dry runs and invocations with `session.metadata: false` do not capture it.

`admin metrics` displays the stored short SHA, commit subject and a
`[dirty]` marker when needed, both above the table and below the totals; `--json`
includes the full stored Git object.
The history view never needs access to the original Git repository. Older
sessions without metadata remain readable, including the former
`invocation.git` layout. No current Git commit is substituted for missing
historical information; the metrics header and footer say `Git: not recorded`.

### Session history

```powershell
pnpm laoban admin sessions
pnpm laoban admin sessions --last 20
pnpm laoban admin sessions --command "^check" --failed
pnpm laoban admin sessions --command "^check --build$"
pnpm laoban admin sessions --dirty --all
pnpm laoban admin sessions --clean --successful
pnpm laoban admin sessions --message "test runner"
pnpm laoban admin sessions --commit fe0a7d1 --json
pnpm laoban admin sessions --session 2026-12-24-012-check
```

The default is the latest ten matching sessions, newest first. The command
filter is a case-sensitive regular expression over the displayed command,
including recorded arguments, mode and
explicit selection flags where available. Use `^check$` to match the exact
command display, or `^check\b` for a command with or without arguments.
Message filtering searches the
whole commit message case-insensitively; the table shows the subject. Dirty
means uncommitted changes, blank means known clean and `?` means unknown.
Status is the session's final overall result (including failures recording
evidence), not its last module status. Missing or malformed results are
`unknown`, not failed. Filter with `--status passed|failed|unknown` or the
convenience flags. The reader neither loads current project definitions nor
queries Git. Historical metadata can be missing or disabled; filters on
unknown facts do not match. JSON retains complete stored messages and
invocation details. Use the session ID with `admin metrics --session <id>`
to inspect its detailed metrics.


## Initialise a workspace

```powershell
pnpm run laoban admin init --list
pnpm run laoban admin init --all --directory examples
pnpm run laoban admin init --directory examples
pnpm run laoban admin init my-app --demo react --directory examples
pnpm run laoban admin init --demo java --directory examples
pnpm run laoban admin init --demo typescript --directory examples --force
pnpm run laoban admin init --list --demo-root demos
```

Syntax: `laoban admin init [name] --demo <demo> --directory <parent>`. The demo
defaults to `typescript`, the positional name defaults to the selected demo,
and the parent directory defaults to the current directory. The destination
is the named child of that parent. Use `.` as the name to initialise the
parent itself. Names must be a single portable directory segment (no
absolute paths or traversal). Other copied project metadata is unchanged.
Use `--all` to initialise every available demo as a named child of the
parent. It cannot be combined with a project name, `--demo`,
`--demo-typescript` or `--list`. It supports `--demo-root` and `--force` and
preflights the complete batch before writing any project.
 The TypeScript example is a standalone pnpm workspace. Use a separate target rather than overwriting the Laoban repository. The normal source is the build-generated ZIP catalogue; `--demo-root` uses a live directory catalogue for developing additional demos. `--list` cannot be combined with a project name, selection or destination/mutation options. Installation preflights all paths, refuses conflicts by default, and `--force` replaces matching ordinary files without removing unrelated data. `--force --nuke` additionally requires an explicit `--directory` and deletes everything in the selected project(s), including hidden files and Git metadata; it keeps the target directory itself. With `--all`, unrelated siblings and the parent are preserved. Source overlap, aliases, roots and home ancestors are refused. The entire deletion tree is checked before any deletion. Managed module files are absent until `update`. Initialisation never invokes Git, pnpm or scripts.

### Development launcher

From the repository root, `pnpm run laoban ...` executes TypeScript directly in transpile-only mode using standard Node conditional exports (`--conditions=development`) and ts-node. It needs no dist directories, does not build or package demos, and never falls back to stale compiled workspace modules. Source init reads the live demos; compiled init reads the packaged catalogue. `pnpm test` also runs on source; `pnpm run build` separately type-checks and emits CommonJS in pnpm dependency order. Use `pnpm --filter '@laoban/cli...' run build` for the CLI and its dependencies. Arguments, caller directory, CLI stdout/stderr and exit status are preserved. Installed/compiled CLI entrypoints use the production exports without the development condition. With `--debug --focus scripts`, the maximum worker message identifies CPU default, machine-local config, or CLI override.

### Durable execution observations

A concrete command with effective `status: true` silently records completed
dispatch status and duration in `.laoban/status/<session-id>/` and
`.laoban/profile/<session-id>/`. The two records share the actual instance ID
and completion time. Module attribution comes from authored ownership, not a
directory override. Native workspace operations such as TypeScript compile
and test produce one record per actual command, not invented per-package
observations. See [session history](../capabilities/session/README.md#durable-status-and-profile-observations).

### Inspect status and profile histories

```powershell
pnpm laoban admin status
pnpm laoban admin status --failed --full
pnpm laoban admin status --module '^errors$' --script test --json
pnpm laoban admin profile --sort mean --successful --last 5
pnpm laoban admin profile --session 20261222-120000-example --full --json
```

Status is a directory-by-leaf-script matrix with alphabetical columns and
rows. Each cell shows the latest observed session as true or false: any
failed recorded step fails the sample, warnings alone do not. Missing cells
are blank (JSON null), not fabricated passes. `--failed` finds failures in
the latest session only, retaining the original columns. Full status shows
the individual records of the selected latest sessions, including errors,
warnings and the expected Laoban 2 log location for attributed records.
Imported history does not guarantee that a corresponding log exists.

Profile shows last, mean, minimum and maximum **measured elapsed durations**
per directory, leaf script and recorded step, plus the number of measured
occurrences (N). The default is the last ten observed sessions per step
series; `--last N` accepts a positive integer. A workspace step with several
parallel producers is one measurement: the first observed dispatch start
to the last observed dispatch finish on the monotonic clock, including
gaps between producers. Individual module measurements and repeated step
occurrences remain independent. `--full` shows the separate producer
observations. Older records without intervals remain individual samples.
`--sort directory|last|mean|min|max`
sorts by directory/script/step or descending duration. `--successful`
requires matching successful status evidence for every observed attempt
of the script/session before applying the sample limit. Warnings alone
are successful.

Both commands accept `--directory`, `--module/-m`, `--component/-c`,
`--project`, `--folder` (case-sensitive regex selectors; folder matches the
recorded working directory), `--script` (exact leaf name), `--invocation`
(exact root invocation), `--session`, `--full` and `--json`. Ownership
selectors use recorded attribution, not today's module definitions; legacy
records without attribution are excluded with a stderr warning only when
ownership selectors are used. The nearest .laoban marker identifies the
workspace even if its current YAML is missing or invalid.

Status JSON contains root, columns and rows, with each present cell
containing session, finishedAt, status and attempts. Profile JSON contains
root and rows with directory, script, step, lastNs, meanNs, minNs, maxNs and samples.
Durations are nanoseconds. Mean is a JSON number, while sorting and text
rounding use the exact ratio. Cumulative work (e.g. the metrics total) is
a separate statistic, not the profile elapsed duration.
Full JSON contains root and individual schema-1 records. Omit optional global
observability flags when consuming JSON. Inspection never creates or mutates
history or runs scripts; historical failures are not command failures.
Malformed or unreadable required evidence is an error. Profile without
`--successful` does not read status history.

## Operational cleanup

```powershell
pnpm laoban admin clean --dry-run
pnpm laoban admin clean
pnpm laoban admin clean --last 20
pnpm laoban admin clean --full
pnpm laoban admin clean --directory demos/typescript --dry-run
```

`clean` discovers the nearest .laoban marker without reading current YAML.
By default, retain the latest ten session IDs across session directories and
observations (including observation-only sessions). `--last <count>` changes
that positive count. Delete older session directories and legacy shards,
and compact current and legacy JSONL files to keep only observations from
the retained sessions. Old timings/status for modules not seen in that
window expire too. Partial cleanup preserves current raw report archives
and directory-local .log files because these are latest-only snapshots.

`--full` explicitly removes all reserved session, profile, status and
results trees and ordinary .log files in the selected scan; it cannot be
combined with --last. It uses Git ignore directory pruning, but a file
ignore for .log does not protect an ordinary .log inside a visited
directory. Independent nested projects are not scanned. Neither mode
touches build outputs, configuration, quality or worker state. It is silent
on success; use `--dry-run`, `--dryRun` or `-d` to preview removals and
compaction. A missing history directory is harmless; a non-directory
history root or active session is a preflight error. Corrupt observations
prevent partial cleanup; --full can remove corrupt history after the
workspace is idle. Do not run cleanup concurrently with scripts.

### Empty directory cleanup

```powershell
pnpm laoban admin clean-empty
pnpm laoban admin clean-empty --directory demos/typescript
pnpm laoban admin clean-empty --all
pnpm laoban admin clean-empty --nuke
```

Like the Haskell command, this is a preview of directories without visible
content, not merely physically empty directories. A removable parent
subsumes its removable descendants. The scan starts at the current working
directory (or explicit --directory), never deletes that root, and does not
select dot-prefixed directories themselves. A visible file, link or special
entry retains its parent. Nested Git and Laoban markers protect projects.
Ignored directories retain their parents, even when hidden; --all includes
ignored directories but never overrides project protection.

**Hidden files and directories inside a selected tree can be deleted,
including .gitkeep, .env, and hidden caches.** Review the preview first:
--nuke explicitly enables deletion, and --all --nuke includes ignored trees.
A hidden subtree containing Git or Laoban project metadata or a special
entry causes preflight to fail rather than silently deleting it. Use
--metrics --profile --debug --focus clean to observe admin.clean-empty.

Both commands build and validate a complete plan before mutation, delete
children before parents, and never recurse through symbolic links. Existing
links in a selected removal tree are removed as links. Deletion rechecks
path kinds and confinement before any mutation; this is not an atomic
filesystem transaction or lock. Run cleanup only when no invocation or
other process is modifying the selected files. An I/O failure during actual
deletion may leave a partially applied plan.

### Native TypeScript compile reports

The TypeScript bundle keeps its native pnpm workspace commands and make
filters. Package builds write TypeScript's plain `--diagnostics` output
to ignored `tsc-results.txt` files. Laoban cleans the selected reports
before the build, then collects compiler error lines, file count and compiler
time for each module. It also records the whole workspace command's wall
time and exit code. The temporary native report is moved into
`.laoban/results/<workspace-relative-module-directory>/tsc-results.txt`
after collection. Only selected reports and their previous archives are
cleaned. A direct `pnpm build` retains its exit code, but compiler
diagnostics remain in the module's temporary report file rather than on
the terminal until Laoban runs its next managed compilation. If the workspace
command fails, missing or unextractable reports (for example from cancelled
modules) remain unobserved; any partial files are archived and their extraction
details are shown without duplicating the command failure. Unextractable reports
after a successful command are evidence failures.


### Native Node test reports

The package test commands use Node's built-in spec reporter for the terminal
and the small `.laoban/reporters/node-test-json.mjs` reporter for
`test-results.json`. The latter consumes the final aggregate
`test:summary` event once, not per-file events or terminal text. The command
remains a native pnpm recursive test command and retains its real exit code.

The TypeScript bundle collects status, total/passed/failed/skipped/todo/
cancelled/suite counts and elapsed milliseconds per selected module using
the same archive lifecycle as compiler reports and the jq-lite extractor.
Results are stored under `.laoban/results/<module-directory>/test-results.json`.
History gets a status and a profile record per completed report, alongside the
workspace command's own status and wall time. Optional reports accommodate
modules without a test script; malformed existing reports remain diagnosed.
Jest can produce its own JSON via `--json --outputFile=test-results.json`;
the extraction query, not the collector, changes (see the script-config
README for an example).

### Metrics summaries

```powershell
pnpm laoban admin metrics --script test
pnpm laoban admin metrics --script compile --json
pnpm laoban admin metrics --clip
pnpm laoban admin metrics --session 2026-12-24-001-check --script test
```

The command reads persisted status and profile observations without loading
current module configuration or allocating a session. Without `--session` it
selects the single latest observed session matching the filters, not the
latest result for each module. An explicit session never falls back to older
records. Select historical ownership with the usual module/component/project
filters. JSON returns `root`, `session`, `rows` and `totals`; durations are
nanoseconds (a decimal string when outside the safe integer range), or null
for incomplete timing evidence.

Text reports group ordinary metrics by script, so test and compile tables have
only the relevant columns. Scoped keys in the form `family.metric.scope` are
presented as separate family matrices (scopes down the rows, metrics across
the columns); the full flat keys remain unchanged in JSON and recorded history.
The global `--clip` option also works with either historical or live metrics,
including `--json`. See Global output options above for failure semantics.

Totals sum reported additive values per script and ownership scope; missing fields stay blank in rows and
do not fabricate zeros. Workspace totals and module totals remain separate;
metric counts from distinct reports should describe disjoint measurements if
they are to be summed. Do not interpret totals as weighted averages,
percentages, or evidence of modules that did not produce a report.
The execution row for a native workspace step shows its measured elapsed
span, not the sum of parallel producers. Distinct step occurrences retain
separate spans (the metrics table sums these when grouped by script).
The module total shows cumulative reported times, not elapsed wall-clock
time (modules may run in parallel).

The self-hosting repository's check composes compile, test and testSummary:

```yaml
check:
  script:
    - script:compile
    - script:test
    - script:testSummary
testSummary:
  script:
    command: global:pnpm laoban admin metrics --script test --session current
    guard: '${hasValidationModules}'
```

Laoban supplies the actual session as `LAOBAN_SESSION` in the child process
environment. `--session current` resolves that value without any shell-specific
variable substitution; outside a Laoban execution it is an error. It is also
available to the status/profile queries. The summary is skipped with an empty
validation selection, and a hard compile failure still blocks testing and the
summary. The test producer uses `stopOnError: false` so failed tests release
the summary but still make the overall invocation fail. This also applies to
other scripts composing that same test producer. The demos do not assume
a self-hosting `pnpm laoban` script exists: add the equivalent reporting step
using the installed CLI when adopting the bundle in another repository.

### Navigating local history

Sessions use `YYYY-MM-DD-NNN-command` names, e.g.
`2026-12-24-001-compile`. Status and profile each contain a single
append-only JSONL file per owning module under `by-module/` (mirroring its
workspace-relative directory), with a separate `__workspace.jsonl` and
`by-project/` for child workspaces. Older session-sharded and flat histories
remain readable. `pnpm laoban admin clean` retains ten recent sessions and associated history;
`pnpm laoban admin clean --full` removes all sessions, status, profile, results and local logs.
Both modes remove .laoban/cache/, regardless of retention count, and preserve durable .laoban/state/; dry-run previews
the same removals.

## Project versions, root templates and publication

`update --patch`, `--minor`, `--major`, `--alpha`, `--beta`, `--rc`,
`--release` and `--set-version <version>` change the single
.laoban/version.yaml release state and regenerate the whole project.
One numeric bump can be combined with one prerelease stage; release and
exact set are standalone. Each stage has a high-water counter, and changing
the base resets all counters. There is no mandatory stage sequence. The version string and derived `releaseTag` are available in scripts/templates;
counters remain internal. Dry-run performs
preflight without writing. Plain update never increments. The optional project-level template
in .laoban/laoban.yaml manages root files using the same template generator.
Module development manifests remain at 0.0.0 and do not need republishing just
to change the authored release version. See the [workspace release guide](../../README.md#publishing-laoban)
for the preparePublish and publish commands and credential handling.

## CLI integration tests

Use `test-support/cli-fixture.ts`'s async `runCli(cwd,args)` for
command-behaviour tests. It registers the real commands through the Commander
adapter with fresh native services and captures output and exit status. It
uses the existing temporary-directory fixtures and real filesystem, Git and
executors, without launching a new ts-node CLI process on every assertion.
Do not mutate process-wide cwd or environment in these tests. Optional service
overrides are useful when testing a specific port failure.

Keep real subprocess coverage for source and compiled entry points, process
exit status, inherited environment, streaming, native runner behaviour and
nested release commands. Run both kinds with `pnpm --filter @laoban/cli test`;
neither requires precompiled application packages.


## Command package boundaries

The CLI is the application composition root. Command families live in `modules/commands/{clean,history,init,inspect,script,update,zip}`, with their own registrars, native adapters and tests. Shared support contains only common CLI infrastructure, not command execution logic. Genuine cross-command workflows live in the private `@laoban/command-workflows` package. The root CLI tests cover assembly and executable behaviour rather than repeating command-specific suites. Package links and devLinks are authored in module metadata so make selection follows real runtime and test dependencies.

### Git subprocess profiling

To measure Git work performed by local script commands (including Git launched
by test workers), use the existing profiling focus and session history:

```powershell
pnpm laoban check --all --build --profile --focus git
pnpm laoban admin profile --operation git --script test
pnpm laoban admin profile --operation git --script test --session 2026-12-27-045-patch-receive --full
```

Git Trace2 collects one duration per completed Git process, including unsuccessful
processes and nested Git processes. These are Git's own elapsed durations, not
the caller's process-startup-to-exit timings; concurrent durations are cumulative,
not additive wall time. Profiling is opt-in and adds diagnostic I/O. Temporary
trace files are discarded after each command; only operation names and numeric
samples are retained in the existing profile records for observed commands.
An incomplete trace is reported separately, not treated as a completed call.

The historical query defaults to the latest matching session with Git profiling
recorded. An explicit session without evidence shows that no profile was recorded.
An observed command that launched no Git processes records zero calls. Use
`--full` for command-instance counts or `--json` for numeric summaries.
Workspace producer totals cannot be attributed to individual packages. This
profiles local script command process trees, not Git used by the initiating CLI
before dispatch or processes executed on a remote worker.
