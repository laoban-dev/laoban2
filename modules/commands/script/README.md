# Script commands

Owns script invocation, selection, planning, dry runs, execution, result extraction and publication script planning. Runtime dependencies do not include the history, inspection, update or init command packages.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Run its tests with:

```sh
pnpm --filter @laoban/command-script test
```

## Failed checks

An actual failed `laoban check` writes and prints a compact `laoban-failure-<session>.md` in its existing session directory. Upload this file first when asking an AI to diagnose the failure. It contains the check identity, Git start/end evidence, failed module reports, failed commands, missing evidence (not invented failures), bounded output tails when no structured details exist, and a reference to the full logs. Successful checks and planning previews do not create a report. Nested checks use their invocation directory. The original command outcome is unchanged.

Checks default to a compact console: session, work starting, observed test totals,
bounded warnings, outcome counts and the report path on failure. Full producer
output, per-module report lines, missing evidence and the detailed test summary
remain in the session logs and archived reports. Use `laoban check --verbose`
for the old live output, `--show-command` to see resolved commands, or
`laoban log --session <id>` from the checked project to inspect all output.
Standalone compile, test, run and other configured scripts retain their usual
output. Patch verification uses the same check presentation.
