# Script commands

Owns script invocation, selection, planning, dry runs, execution, result extraction and publication script planning. Runtime dependencies do not include the history, inspection, update or init command packages.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Run its tests with:

```sh
pnpm --filter @laoban/command-script test
```

## Invocation preparation

The command compiles request-only rules before acquiring workspace knowledge.
`invocation-request.ts` retains diagnostic precedence and reuses the intent,
worker and selector compilers. `workspace-preparation.ts` acquires selected
modules, impact, runtime and optional native inventory in order. It records
preflight context before later acquisitions can fail.
`script-expansion.ts` expands the effective plan, probes ready leaf scripts
for failure retries, and reads optional profile history only when the ready
plan opts in. These stages retain the shared planner and do not allocate
execution sessions or dispatch commands.

## Plan presentation and observation identities

`plan-presentation.ts` projects the existing expanded and normalised graphs
into readable previews and session plan documents, preserving generation
order, dry-run compaction and nested session log paths.
`observation-identity.ts` constructs command and report identities before
execution, keeping command ownership distinct from report ownership and
reusing the existing validation definition digest. Dispatch, recording and
report collection remain in their existing effectful boundaries.

## Command execution

`command-execution.ts` owns a single recorded instance: mandatory log
admission, report preflight, profiled dispatch, command observations and
report collection. It reuses the session recorder and report handlers.
Producer output tails exclude report diagnostics; structured report failures
suppress redundant tails. Recording evidence remains separate from command
outcomes, and scheduling and session lifecycle remain with the caller.

## Report collection

The existing report extractor supplies raw fields to a pure observation
validator. Status, profile and output are projected only after the complete
extraction is valid. Missing and incomplete reports retain their distinct
diagnostics; invalid fields do not produce partial observations. Recording
and archival remain separate effects. All extractors finish before any raw
file is archived (even if extraction or recording fails), and a failed copy
never removes the producer's report.

## Publication progress

Compact publication timings use the same logical step spans as validation.
Use the existing step `name` in the script configuration to give release
phases readable names; unnamed steps use their script and occurrence. Each
phase shows a start and completion, including command outcomes. Larger
phases show their command count and up to three intermediate completion
milestones. A failed prerequisite never produces a fabricated timing for
a phase that did not start. Each publication invocation reports its own
elapsed execution time and passed, failed and blocked command totals;
nested durations are included in the parent duration, not added to it.
Timing does not change command selection, dependency order, logs or release
semantics. Use `--verbose` for the original live output.

## Validation output and failure reports

An actual failed `laoban check`, `laoban compile` or `laoban test` writes and prints a compact `laoban-failure-<session>.md` in its existing session directory. Upload this file first when asking an AI to diagnose the failure. It contains the validation invocation identity, Git start/end evidence, failed module reports, failed commands, missing evidence (not invented failures), bounded output tails when no structured details exist, and a reference to the full logs. Successful invocations and planning previews do not create a report. Nested validation invocations use their invocation directory. The original command outcome is unchanged.

All three commands default to a compact console: session, work starting and finishing with elapsed times, observed compilation and test totals,
bounded warnings, a short outcome and the report path on failure. Failed validation
shows up to three failed report previews (project-relative paths, first cause and
short assertion diff rather than a stack trace), native output tails when structured
errors are unavailable, and a count and one example of missing or incomplete reports
(not confirmed failures). A single inspection command points to the package when
there is one known failed package, or the whole session otherwise. Other test
outcomes are not counted as failed assertions. Full producer output and all
original observations remain in the session logs and archived reports. Use `--verbose`
for the old live output, `--show-command` to see resolved commands, or
`laoban admin log --session <id>` from the selected project to inspect all output.
Each logical script step is timed from its first command starting to its last command finishing, including concurrent producers and report collection. An execution elapsed line measures the full scheduled run, not planning or final session persistence. Start and completion use separate lines so concurrent output and redirected logs remain readable. Partially blocked steps report the measured span and blocked count; entirely blocked steps are not timed.
Ad-hoc run and other configured scripts retain their usual
output. Patch verification uses the same check presentation.

## Publication console

Publication keeps successful quality checks, Git preflight probes, internal dry runs, updates and artifact preparation in the session logs. Failed quiet steps replay their output; nested validation still displays its compact result and failure report. Publication has a root outcome and a single full-session log hint, rather than repeating the invocation diagnostics at each level. Use `--verbose` to restore full output throughout the same workspace session; direct planning and diagnostics commands continue to display their requested output.

Publication failures (including preflight, artifact preparation, upload and cleanup) write the same session-local Markdown evidence even when no validation command ran. Use the root
`laoban admin log --failure --session <id> --clip` hint to copy all root and nested reports; use the exact `laoban admin log --session <id> --path <log>` command in a report to replay only the failed instance. Reports include the configured release version when known and advise inspecting Git and registry state before retrying a possibly partial release. Registry verification is read-only; no automatic retry, rollback or publication is performed.

The compact root failure output includes the same phase-specific next steps
as the saved report, including the original-session upload or tag command
when the recorded phase supports it. It also displays the read-only Git and
registry inspection commands. A planning refusal does not suggest release
recovery commands; fix the reported problem first. Nested invocations do not
repeat the root guidance.

### Release lifecycle and recovery

Actual publication invocations identify the configured release version.
The root publish outcome summarizes the six standard phases from the actual
terminal command results; failure reports retain individual completed,
failed and not-executed operations. A completed upload command can mean
that an exact version was already visible, not that a new tarball was
uploaded. For a custom release layout the report retains the actual
operation counts without assuming the standard recovery sequence.

Resume advice depends on the observed stage, not a new release database:
fix preflight/preparation before starting again; inspect Git after an
interrupted commit or push; retain original dist artifacts after an upload
failure and confirm their versions before explicitly resuming uploads.
Use `laoban publishPackages --build --session <original-session-id>` or
`laoban tagRelease --build --session <original-session-id>` to recover.
Laoban reads the original upload invocation's recorded Git SHA (after the
release commit), refuses missing or ambiguous evidence, and aborts before
running any commands if current HEAD differs. Standalone uploads may also
reference a successful preparation on an unchanged clean commit. No separate
release state is stored. This does not establish artifact integrity.

If publication is interrupted before writing its final result, run
`laoban publish --recover --session <original-session-id>`. This reads
the original plan and instance events through session data access, including
the nested upload result when available. Publication always records these
ordinary session documents even when optional recording is disabled for other
scripts. Missing completion events are unknown outcomes, not failures or
proof of no side effects; absent start events are also not proof of absence.
The inspection compares HEAD with the recorded release revision and provides
conditional next steps, without dispatching commands or creating a session.
A remaining active marker can be stale: confirm all release processes have
stopped before retrying. Existing completed/failed sessions retain their
normal outcome and failure-report path. Older or custom plans with insufficient
evidence give conservative inspection guidance.

After a tagging failure inspect local and remote tags rather than
republishing; after successful tagging retry only cleanup if appropriate.
Registry visibility is independent and may lag. No command is replayed
automatically, no tag is overwritten, and no rollback is inferred.

Mutating release scripts and their nested validation use the local release
checkout, even if ordinary scripts default to worker dispatch. Explicit
`--worker` is rejected for these scripts. Read-only registry verification
does not have this special restriction.
