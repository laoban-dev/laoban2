# @laoban/command-history

Historical status, profile, metrics and session CLI commands.

Registers `log`, `admin status`, `admin profile`, `admin metrics` and `admin sessions` through the CLI transport port. Uses injected filesystem and observation services, not the application composition. Tests exercise the real parser and historical fixtures without booting the root CLI.

Run locally with `pnpm --filter @laoban/command-history test` (no dist required).

## Elapsed-time profiles

`admin profile` summarises actual measured durations per directory, script
and step. The last ten observed sessions per series are selected by default;
`N` counts individual measurements, not sessions. Multiple attempts in one
session remain separate samples, so even overlapping attempts are never
summed to estimate elapsed time. `--full` retains the original individual
observations. Existing JSONL records require no migration.

`admin metrics` still explicitly labels the sum of module report times as
cumulative work. `--critical-path` continues using one recorded workspace
producer and its attributed module timings.

## Critical path

```sh
pnpm laoban admin profile --critical-path
pnpm laoban admin profile --critical-path --script compile --session 2026-12-25-001-check --json
```

The default script is `compile`. Select the most recent recorded workspace
execution, optionally by exact session or invocation (or only successful
executions with `--successful`). The module samples must be successful reports
attributed to that exact producer. They are never borrowed from another run.
The weighted longest dependency chain uses the current authored module graph,
not a historical snapshot or the actual pnpm scheduling trace.

Workspace elapsed time and cumulative measured module time are reported
separately. The estimated critical path is a dependency-only bound using the
recorded durations; it excludes unmeasured startup, scheduling and other
overheads. A partial make, failed/duplicate report or changed module identity
leaves an explicit incomplete lower bound, unknown durations and missing
module reasons. No module selectors, `--full`, `--last` or `--sort` are supported
in this mode because they would change or mix the model. Other profile modes
remain historical-only and do not need current configuration.

## Failure diagnostics and logs

When a script fails, Laoban prints ready-to-copy log commands pinned to the
actual session. Known failed packages are listed once; a whole-session
command is always included (even when pnpm cannot attribute a failure).

```sh
laoban log
laoban log -p @laoban/session
laoban log -p @laoban/session --session 002-test
laoban log 2026-12-25-002-test
laoban log -p @laoban/session --session 002-test --clip
```

Without a session selector, replay the latest recorded session. An exact ID
wins over a literal, case-sensitive substring; multiple matches select the
newest using the same ordering as `admin sessions`. A package selector is
an exact package name, not a regex. If no matching logs exist, report that
rather than silently reverting to an older run.

The command reads existing logs only, including legacy and nested invocation
log names. Direct module logs work even without status recording. When a
module's status was extracted from a workspace-wide command (e.g. pnpm),
the entire shared producer log is replayed once, not line-filtered. No Git
or current YAML is required.

Add `--clip` to any log selection to copy the same complete text (including
session and file headers) to the system clipboard instead of printing it.
The clipboard is updated once, after all selected files have been read.
Successful copies print a short confirmation. Selection, read or clipboard
errors are still reported with a nonzero exit code.

The native adapter uses Windows PowerShell, macOS `pbcopy`, or the Linux
desktop's `wl-copy` (Wayland) or `xclip` (X11). No additional npm dependency
is required; the Linux clipboard utility must be installed on the machine.
Headless or unsupported environments get an explicit error.
