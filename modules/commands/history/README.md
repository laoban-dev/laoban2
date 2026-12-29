# @laoban/command-history

Historical status, profile, metrics and session CLI commands.

Registers `log`, `admin status`, `admin profile`, `admin metrics` and `admin sessions` through the CLI transport port. Uses injected filesystem and observation services, not the application composition. Tests exercise the real parser and historical fixtures without booting the root CLI.

Run locally with `pnpm --filter @laoban/command-history test` (no dist required).

## Query validation

The pure query compiler in `src/history-query.ts` uses ordered validation
rules for mode compatibility, followed by the shared selector compiler and
scalar parameter validation. The CLI retains the first mode or parameter
diagnostic and all selector regex diagnostics; it never acquires history
before validation succeeds.

## Elapsed-time profiles

`admin profile` summarises actual measured durations per directory, script
and step. The last ten observed sessions per series are selected by default;
`N` counts measured step occurrences, not sessions or pnpm producers.
For a partitioned workspace step the elapsed time spans the first observed
producer dispatch to the last observed producer completion, using the
monotonic clock, including gaps between producers. Log setup, report
extraction and session finalisation are outside that dispatch timing.
Independent module reports retain their own timings. `--full` retains
individual producer records. Old JSONL records require no migration but
lack intervals, so their individual durations cannot be retrospectively
combined; mixed old/new histories may count old producers separately.

`admin metrics` uses the same elapsed spans for workspace execution rows
and still labels the sum of module report times as cumulative work.
Each script gets its own columns. Scoped metrics (`family.metric.scope`)
are transposed into separate family matrices; a single measured row is also
its cumulative total, so it is not printed twice. JSON preserves every
original key, row and total. Add `--clip` to copy the full selected text or
JSON report once while still printing it. Clipboard failures leave the
console report intact and return a nonzero exit code.
`--critical-path` uses one recorded workspace step and its attributed
module timings across all of that step's producers.

## Critical path

```sh
pnpm laoban admin profile --critical-path
pnpm laoban admin profile --critical-path --script compile --session 2026-12-25-001-check --json
```

The default script is `compile`. Select the most recent recorded workspace
execution, optionally by exact session or invocation (or only successful
executions with `--successful`). The module samples must be successful reports
attributed to the producers of that exact step occurrence. They are never
borrowed from another run.
The weighted longest dependency chain uses the current authored module graph,
not a historical snapshot or the actual pnpm scheduling trace.

Workspace elapsed time and cumulative measured module time are reported
separately. The estimated critical path is conditional on the dependency graph being
enforced by execution. Independent workspace groups can overlap across its
edges; an estimate exceeding elapsed time is explicitly diagnosed. It is not
a lower bound on such actual execution. A partial make, failed/duplicate report or changed module identity
leaves an explicit incomplete lower bound, unknown durations and missing
module reasons. No module selectors, `--full`, `--last` or `--sort` are supported
in this mode because they would change or mix the model. Other profile modes
remain historical-only and do not need current configuration.

## Workspace execution timeline

```sh
pnpm laoban admin profile --script test --timeline
pnpm laoban admin profile --script test --timeline --successful
pnpm laoban admin profile --script test --timeline --session 2026-12-25-005-test --full
pnpm laoban admin profile --script test --timeline --json
```

Each row is one observed workspace command (e.g. one pnpm producer, not one
module). Start and finish are relative to the earliest producer start of the
latest matching logical step, using the recorded monotonic timestamps. The
timeline reports actual overlap, elapsed time including gaps, status, and
peak concurrent workspace commands. It does not claim to measure internal
pnpm/runner concurrency. `--full` lists observed module owners and instance IDs;
JSON always includes exact offsets and observed module names. Module membership
comes from correlated status/profile reports, not a reconstruction of today's
plan. Missing reports may therefore understate membership. Missing producer
timings are flagged if status evidence exists. Old records without monotonic
starts cannot supply a timeline. No new recording configuration is needed.

Select one exact session or invocation, optionally `--successful`. Without
`--script`, select the latest matching workspace step of any script. The
timeline does not need the current module graph or read current YAML.
Module selectors, `--last`, `--sort` and `--critical-path` cannot be combined
with this mode.

## Incomplete sessions

`laoban admin sessions --status timed-out` selects sessions with no recorded
completion whose age has reached the configured history timeout. JSON rows
include `timedOut: true`; both completion and success remain unknown. They
are not included in `--failed`. Actual late completion supersedes the timeout.
See `sessionHistory.incompleteTimeoutMinutes` in the runtime configuration.

## Failure diagnostics and logs

When a script fails, Laoban prints ready-to-copy log commands pinned to the
actual session. Known failed packages are listed once; a whole-session
command is always included (even when pnpm cannot attribute a failure).

```sh
laoban admin log
laoban admin log -p @laoban/session
laoban admin log -p @laoban/session --session 002-test
laoban admin log 2026-12-25-002-test
laoban admin log -p @laoban/session --session 002-test --clip
laoban admin log --failure --session 002-test --clip
laoban admin log --session 002-test --path logs/project-example/test-step-002-group-001.log
```

Without a session selector, replay the latest recorded session. An exact ID
wins over a literal, case-sensitive substring; multiple matches select the
newest using the same ordering as `admin sessions`. A package selector is
an exact package name, not a regex. If no matching logs exist, report that
rather than silently reverting to an older run.

Use `--path` with a session selector to replay one exact recorded log (copy the Inspect command from a failure report). It cannot be combined with `--package` or `--failure`; missing paths do not fall back to another log or session.

Use `--failure` to display the existing Markdown failure report (including
reports recorded by nested invocations) instead of the raw logs. It cannot
be combined with `--package`. If the selected session has no report, the
command reports that explicitly; it does not fall back to older reports.

The command reads existing logs and failure reports only, including legacy and nested invocation
log names. Direct module logs work even without status recording. When a
module's status was extracted from a workspace-wide command (e.g. pnpm),
the entire shared producer log is replayed once, not line-filtered. No Git
or current YAML is required.

The CLI's global `--clip` option copies the same displayed log text
(including session and file headers) once, as well as printing it. If a read
fails after some logs have been printed, that partial stdout is copied for
diagnosis; selection or read failures with no stdout leave the clipboard
unchanged. Clipboard failure never suppresses console output or hides an
earlier error.

The native adapter uses Windows PowerShell, macOS `pbcopy`, or the Linux
desktop's `wl-copy` (Wayland) or `xclip` (X11). No additional npm dependency
is required; the Linux clipboard utility must be installed on the machine.
Headless or unsupported environments get an explicit error.
