# Inspection commands

Owns module listing, configuration inspection, graph inspection, variables, scripts, template inspection and architecture reporting. The architecture report renderer groups existing findings by declared component, module or defect without changing the policy evaluation or JSON contract.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Run its tests with:

```sh
pnpm --filter @laoban/command-inspect test
```

## Migration status (Laoban 1 to Laoban 2)

```sh
laoban admin migration status
laoban admin migration status --full
laoban admin migration status --json
laoban admin migration status --directory path/to/project
laoban admin migration status -d path/to/project
laoban admin migration status --full --clip
laoban admin migration status --json --clip
```

This command is read-only and works before a `.laoban/laoban.yaml` exists. It
finds the nearest V1 or V2 project, pairs module descriptors by directory and
reports root/version presence, module states, templates, legacy configuration
references and script declarations. Summary counts distinguish file presence
from valid pairs; `both` means the two descriptors parse and their identities
agree, not that their generated output is equivalent. `new-only` cannot prove
that a historical migration ever occurred. `partial` indicates artifacts
without their corresponding root configuration.

The default report shows counts; `--full` shows files and findings; `--json`
emits the full inventory, including diagnostic severity, code and path. Add
`--clip` to copy the selected report to the system clipboard instead of
printing it (a successful copy prints a confirmation). A
report containing findings is a successful inspection (exit zero); inability
to locate a project fails. Discovery is recalculated on every invocation.

The scan includes ignored descriptor files deliberately, excludes dependency
and common build trees, registered template folders and nested Git/Laoban
projects, and does not follow directory symlinks. It checks local legacy
configuration parents and template sources without reading template contents.
External references (including `@laoban@`) and paths outside the project are
reported as unresolved; no network fetch occurs. Legacy post-processors and
templating needing review are reported. A legacy template with a missing
source is invalid. V2 verification uses the existing workspace loader and
checks declared source presence; if that load fails, directly declared
templates are still reported as known/unresolved, with an explicit incomplete
catalogue indicator. This is not a generation-equivalence or completion check.
No files, migration state or sessions are created.
