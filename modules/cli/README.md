# @laoban/cli

Application composition and command-line presentation. Commander is isolated in the `@laoban/cli-commander` adapter. The application registers portable command descriptions and handlers with the `@laoban/cli-transport` port. Only the executable selects the actual adapter. The same command registration can be tested using the memory adapter.

```sh
pnpm run laoban --help
pnpm run laoban zip --help
pnpm run laoban zip
pnpm run laoban zip --directory demos/typescript
pnpm run laoban zip --metrics --profile --debug
pnpm run laoban --focus files zip --metrics --profile
pnpm run laoban admin systems
```

The ZIP command archives the enclosing Git working tree, not just the invocation directory; it prints the published archive path. Uncommitted selected ordinary files are included. Git must be installed.

## Observability

Global options can precede or follow a command:

- `--metrics`: attempts, failure counts, visited/ignored directories, ignored files, zipped files.
- `--profile`: elapsed stage durations, summarized in milliseconds.
- `--debug`: diagnostic messages.
- `--focus <systems>`: restrict enabled observers to comma-separated systems. Does not enable them. Currently `config`, `files`, `module-graph`, `modules`, `scripts`, `variables` and `zip` (also the corresponding `laoban:` prefixes); unknown names fail before running the command. List available systems with `admin systems`.

Metrics names: `zip`, `zip.failure`, `zip.files.zipped`, `files.directories.visited`, `files.directories.ignored`, `files.ignored`. The failure counter appears only if incremented. Directory counts describe walker decisions, not files inside pruned subtrees. Profile stages: `zip.total`, `zip.write`, `files.walk`, `files.read`, `files.read.file`. Timings are cumulative and nested; do not add them to calculate wall-clock time.

Observations are per invocation and printed after the command even when it fails. Without options the archive path remains the sole normal output. Parser errors and help are handled before running command actions. These flags control runtime instrumentation, not persisted per-commit project quality metrics or the independent authored status/profile history.

Use `pnpm --filter '@laoban/cli' test` without building.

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

## Configuration inspection

```sh
pnpm run laoban config tree
pnpm run laoban config tree --json --no-reduction
pnpm run laoban config view --stage fragments
pnpm run laoban config view --stage canonical
pnpm run laoban config view --stage merged --context context.yaml
pnpm run laoban config view --stage effective --context context.yaml --json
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

- `--make` (default) or `--build`: mutually exclusive invocation intent, available as the typed `options.mode` in all commands, guards and composed references. Neither flag is forwarded to the shell. `options.clean` is false until clean validation is wired. Build retains native compiler caches.
- `--dry-run/-d` (also `--dryRun`): print the resolved commands without running anything.
- `--generational-plan/-g`: show the prerequisite-first groups.
- `--plan expanded`: inspect candidates, skip reasons and labelled edges before contraction.
- `--plan normalised`: inspect the executable graph after skip contraction and optional transitive reduction. `--no-reduction` retains redundant edges.
- `--json`: structured plan output, including stable invocation-local IDs, nodes, edges and (for normalised plans) skipped candidates and generations.
- `--show-command/-s`: print directory and resolved command before running it.

Planning finishes before execution. Real execution uses a local pull worker pool (available logical CPUs by default). A hard failure blocks dependent instances; independent instances still run. A soft failure (`stopOnError: false`) releases dependants but still causes a nonzero invocation exit. Laoban diagnostics go to stderr. Child stdout and stderr are combined into each session log and presented on stdout. Output is streamed; stdin is closed.

Use `--metrics --profile --debug --focus scripts` to observe invocation stages. Omit observation flags for machine-readable JSON. Session logs are persisted (see below); commands with effective `status: true` also append durable status and profile records. Pure historical projections are available in the session library; administrative CLI queries and recursive project composition are deferred. An active module-scoped `make: true` step skips unaffected modules in make mode; build bypasses impact filtering. Workspace-scoped steps must not use that shorthand.

TypeScript's compile and test are workspace-scoped native pnpm operations. Check runs them in succession. Laoban’s own tests run against source; the standalone demo consumes its emitted artifacts. Both compile and test use the same native pnpm directory filters for the intersection of selected modules and the validation set (all selected modules in build mode). When a single compatible group validates the entire project, commands are unfiltered: `pnpm -r run build` and `pnpm -r --if-present run test`. Empty validation sets skip both. Make excludes unchanged prerequisites; their compiled artifacts must already exist if needed. Use an unfiltered build after removing dist directories. The module/component/project/folder selectors and ordinary script semantics remain intact; linked prerequisites can enter as before. JSON plans and session plan metadata include `options` and `impact`.

Make uses the union of staged, unstaged and non-ignored untracked paths relative to the project. When that is empty it compares HEAD with its first parent. Missing Git/history (including a first commit with no parent), shared/unowned files, removed modules and an invalid dependency graph conservatively select all modules. The graph ripple follows links/devLinks, not peerLinks; it includes changed modules and their transitive consumers, not unchanged prerequisites. This is a Git-change baseline, not a last-successful-build cache.

```powershell
pnpm laoban check --make --dry-run --debug --focus scripts
pnpm laoban test --build --dry-run
pnpm laoban test --build -m '^@laoban/errors$'
```

The debug line explains the baseline and directly changed/affected counts, or the reason for full validation and total workspace modules required. The JSON plan exposes the corresponding names and reason; full validation does not claim that all modules changed. A null changed list means attribution is unavailable. For an authored module-scoped command, set `make: true` to opt into the same impact set; use `linksOrder: true` if module dependency ordering is required.

The expanded plan view also respects `--no-reduction`; reduction of that view is diagnostic only and never feeds execution. Normalised JSON plans include `singletons`, the IDs of all effectively exclusive runnable nodes, independently of their authored `singleton` flags. Guard skip provenance remains available in `skipped`.


## Control local workers

```sh
pnpm run laoban check --workers 4
pnpm run laoban check -w 4 --show-command
```

The optional machine-local `.laoban/config.yaml` contains:

```yaml
local:
  workers: 4
```

The CLI wins over a valid file, which wins over the available logical CPU count (Node `os.availableParallelism()`). Invalid counts and malformed files fail before executing commands, even with a CLI override. Dry runs and graph views do not load machine-local settings; explicitly supplied worker options are still validated. The configuration is read only at the invocation workspace root, not inherited or exposed to templates. It is already excluded from Git.

The number is a maximum, not a commitment to start that many simultaneous commands. Workers pull dependency-ready work immediately, independent of generations. Runtime-exclusive tasks stream live; other tasks replay complete logs to stdout without instance interleaving. Worker count changes execution concurrency, not the plan. Existing `scripts` observations include runtime configuration acquisition and total execution time; no new observation system is needed.

### Session logs

Real invocations record under `.laoban/sessions/<id>/`. By default `session.json`, `result.json` and one authoritative log per dispatched instance are written. Optional machine-local `session.plan` and `session.events` record the normalised plan and JSONL events. Each completed instance also projects its log into the working directory’s `.log`: first publication replaces, subsequent ones append. Use `--debug --focus scripts` to locate the session ID. Normalised JSON planning includes expected log paths without writing files. See [session recording](../capabilities/session/README.md).


## Initialise a workspace

```powershell
pnpm run laoban init --list
pnpm run laoban init --directory ../new-project
pnpm run laoban init --demo-typescript --directory ../example
pnpm run laoban init --demo typescript --directory ../example --force
pnpm run laoban init --list --demo-root demos
```

Default target is the current directory and default demo is `standard`. The TypeScript example is a standalone pnpm workspace. Use a separate target rather than overwriting the Laoban repository. The normal source is the build-generated ZIP catalogue; `--demo-root` uses a live directory catalogue for developing additional demos. `--list` cannot be combined with selection or destination/mutation options. Installation preflights all paths, refuses conflicts by default, and `--force` replaces matching ordinary files without removing unrelated data. The destructive Haskell `--nuke` option is intentionally not implemented. Initialisation never invokes Git, pnpm or scripts.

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
