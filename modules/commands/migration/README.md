# Migration commands

Owns conversion of Laoban 1 projects to Laoban 2, including status, templates, package manager, project and all-in-one migration. The application composes the command through injected filesystem, format, generation and execution services.

Run its tests without the root CLI:

```sh
pnpm --filter @laoban/command-migration test
```

## Migration status (Laoban 1 to Laoban 2)

```sh
laoban admin migration status
laoban admin migration status --diagnostics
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

The default report distinguishes conversion readiness from cleanup. JSON retains
the coarse lifecycle `status` (e.g. `in-progress`) and adds `readiness`
(state, reasons, and pending generation paths) and `legacyCleanup`.
`ready-for-verification` requires valid and complete V2 metadata, a matching
legacy version where present, converted templates, a pinned pnpm manifest and
managed root files, a valid module graph, and an ordinary read-only update plan
with no outstanding creates or replacements. Warnings still need review;
readiness does not prove pnpm install, build or tests will pass. `blocked`
indicates errors or conflicts, `incomplete` indicates unfinished conversion,
and `not-applicable` is used for new-only projects. Cleanup remains pending
when known legacy artifacts or old lockfiles are present. No historical
migration or safe-to-delete assertion is made.

Readiness decisions are pure rules in `migration-readiness-rules.ts`. The
ordered initial states take precedence over independent conversion
requirements, which use the validation library to accumulate reasons.
Generation coverage is checked before validating proposed manifests; manifest
findings take precedence over pending generation, followed by the actual
root package-manager pin and files, then the development prerequisites for
AI delivery. `migration-readiness.ts` uses the ordinary
workspace graph, update planner and file validator to acquire evidence only
when required. It never executes or writes the plan.

The default report shows counts and, when there are findings, how to view them.
`--diagnostics` shows only errors, warnings and suggested actions, without the
module and template inventory. `--full` shows files and the same findings;
`--json` emits the full structured inventory, including diagnostic severity,
code and path. JSON takes precedence over both text views; full takes precedence
over diagnostics-only. Add
`--clip` to also copy the selected report to the system clipboard, unchanged.
Console output (including JSON) is identical with or without `--clip`.
Clipboard failures leave the report visible and return a nonzero exit code. A
report containing findings is a successful inspection (exit zero); inability
to locate a project fails. Discovery is recalculated on every invocation.

Internally, `migration-evidence.ts` classifies acquired evidence using pure
state rules. `migration-source-access.ts` handles bounded native and bundled
document acquisition using the existing injected file/format ports; it returns
findings with the acquired evidence instead of mutating the inventory.
`migration-document-validation.ts` composes independent legacy descriptor checks
using `@laoban/validate`. Invalid parsed descriptors retain their identity and
document for subsequent inspection, while unreadable documents do not.

`migration-legacy-project-inventory.ts` discovers configuration inheritance,
scripts and template registrations in declaration order, retaining findings
from invalid but readable parents. Template declaration interpretation lives in
the pure `migration-legacy-template-rules.ts` helpers (including independent
validator-library checks). `migration-legacy-template-inventory.ts` traverses
parents, registrations and sources using the same offline acquisition boundary.
Only descriptors are read; source files are inspected for availability.
Template reuse and cycle detection are local to one discovery. No conversion,
delete or merge operations are performed by this inventory.

`migration-module-inventory.ts` owns the migration-specific directory scan.
It independently acquires V1 and V2 descriptors using the existing validators
and parser, then pairs their evidence and checks names and template
registrations without filesystem access. The scan returns findings and optional
package compatibility inputs to the orchestrator.
`migration-current-template-inventory.ts` retains provisional folder, map and
orphan catalogue evidence when the strict workspace loader cannot load V2;
when it succeeds, the existing resolved catalogue (including overrides)
supplies the authoritative definitions. Normal and initialisation sources
are inspected for availability, never read by the inventory.

The scan includes ignored descriptor files deliberately, excludes dependency
and common build trees, registered template folders and nested Git/Laoban
projects, and does not follow directory symlinks. It checks local legacy
configuration parents and template sources without reading template contents.
The original Laoban 1 common configuration, init and template resources are
embedded as a UTF-8 snapshot (including the original MIT licence) in
`src/legacy-common.ts`. The resources are included automatically in compiled
packages, and `@laoban@/` references resolve offline against this snapshot.
Full and JSON output identify bundled configuration parents, template parents,
file sources and post-processor inputs. Relative references may remain within
the project or the bundle; a bundle reference can never read the host filesystem.
URLs and unsupported external paths are unresolved; no network fetch occurs.
Both legacy array and target-keyed map descriptors are inspected, including
parent references and default source prefixes. No inheritance, scripts,
post-processors or templating are executed. Constructs needing conversion
review remain diagnostics. A legacy template with a missing
source is invalid. V2 verification uses the existing workspace loader and
checks declared source presence; if that load fails, directly declared
templates are still reported as known/unresolved, with an explicit incomplete
catalogue indicator. Readiness verifies the current V2 generation plan, not equivalence with V1 or permission to delete legacy files.
No files, migration state or sessions are created.

## Convert module descriptors and version

```sh
laoban admin migration convert -d path/to/project --dry-run --full --clip
laoban admin migration convert -d path/to/project
laoban admin migration convert -d path/to/project --json
```

This stage creates `module.laoban.yaml` alongside each valid legacy
`package.details.json`, and `.laoban/version.yaml` from `version.txt` if
present. The directory selector discovers the nearest project and converts
its entire module inventory. The existing structured format registry is
used for decoding and encoding. Module metadata, packageJson and all
dependency lists are retained. All entries of the legacy `guards` object
become ordinary module-level fields; conflicting authored fields are errors.
Guard expressions are not evaluated. The version's prerelease counter is
seeded by the existing V2 version logic.

Dry-run performs the same preflight but writes nothing, including directories.
Add `--clip` to copy the complete report to the system clipboard as well as
printing it. Console output (including JSON) is unchanged; clipboard errors
leave the report visible and return a nonzero exit code. On a real conversion
the files have already been created before the clipboard is updated.
Equivalent existing descriptors and matching version states are unchanged
(regardless of formatting, including retained higher version counters).
Differing or invalid targets, duplicate identities, invalid inputs and unsafe
paths block conversion before writes. New-only descriptors are not converted.
The actual writes are exclusive creations; an unexpected I/O failure can
leave a partially applied conversion, which can be inspected and retried.
No original files are removed, no templates or project configuration are
created, and no Laoban scripts are migrated or executed in this stage.
Migration status will report partial until the V2 root configuration exists.

## Convert legacy templates

```sh
laoban admin migration templates -d path/to/project --dry-run --full --clip
laoban admin migration templates -d path/to/project
laoban admin migration templates -d path/to/project --json
```

Converts the effective registered legacy catalogue (including bundled
`@laoban@` templates) to `.laoban/templates/<name>/template.yaml` and
its source files. It does not modify the legacy catalogue or root configuration.
The project configuration migration will register `templates` later.
The original project-root `templates/` remains untouched. An existing
`.laoban/templates2/` from an earlier migration remains supported; to use
the standard name, move it to `.laoban/templates/` and change its registration
in `.laoban/laoban.yaml` if present. Do not merge the folders blindly.
To try generation now, set `templates: templates` in the V2 root configuration
and provide its project properties and version.

Legacy file arrays and maps, ordinary copies, dollar-brace templates,
sample ownership, parent deletions and structured merges are supported.
A compatible registered parent is retained; inheritance requiring deletion
or replacement is flattened. The npm packageJson post-processor becomes
JSON layers and moduleDetails.packageJson injection; the existing TypeScript
language contributor supplies internal links (using workspaceDependencyVersion,
which defaults to workspace:*). Legacy property references are promoted to
the V2 dictionary. Empty directory declarations are explicitly reported for
review, not recreated. The legacy `checkEnv(...)` post-processor is
intentionally retired: migration preserves the file under normal generation
rules but does not run or warn about the environment check. Other unsupported
post-processors or template syntax block the conversion. XML is not supported
by this migration stage.

Conversion shares declaration recognition with legacy inventory, but retains
its stricter validation and first-error order. The source loader establishes
effective files in authored parent order; pure conversion rules choose layers,
inheritance and target actions. Output rendering plans the descriptor and
source bytes before the command observes or writes any targets. The source
cache is conversion-local and its bytes are checked again before writes.

Dry-run and real conversion perform preflight across the entire catalogue.
Missing, external or linked inputs, unsafe paths, different existing files
and unexpected existing source files block writes. Identical targets are
unchanged on rerun. Writes are exclusive; unexpected I/O failures can still
leave partial results. The full report contains paths, not source contents;
--clip prints the report and copies it to the clipboard. No project scripts
are migrated or executed.

## Convert project configuration

```sh
laoban admin migration project -d path/to/project --dry-run --full --clip
laoban admin migration project -d path/to/project
laoban admin migration project -d path/to/project --json
laoban admin migration project -d path/to/project --scripts integration,coverage --dry-run --full
laoban admin migration project -d path/to/project --test-runner jest --dry-run
```

Run this after converting module descriptors, the version and templates.
The command recursively resolves local and bundled V1 configuration parents
offline, merges each subtree in legacy parent order, and preserves effective
properties (including external dependency versions). It writes the V2 root
configuration and registers the existing templates catalogue. The standard
TypeScript workflow bundles and Node test reporter come from the same
packaged/live demo catalogue used by init; they are not a second copy of
the standard workflow implementation. The runner defaults to an authored
testRunner, Jest when a jest property exists, otherwise Node; override with
--test-runner node or jest.

The conversion-specific inheritance loader (`migration-project-source.ts`)
returns the effective legacy document and the observed native source bytes.
A shared parent is read once but merged at every authored edge: this differs
deliberately from the inventory's de-duplicated declarations. The original
bytes are retained for the pre-write reobservation, with the same bounded
path checks. `migration-project-rules.ts` owns the pure conversion
requirements, effective settings and ordered warnings, and construction of
the proposed root document from those settings and translated scripts. The
command retains catalogue and workflow acquisition, V2 parser/graph
validation, target preflight, byte verification and writes.

V2's standard compile, test, check and publication workflow replaces old
Laoban scripts by default. The report lists omitted effective script names
with --full or --json. Supply --scripts with a comma-separated list to
translate supported custom legacy commands. Script/module guards, scope,
link ordering, status, working directory and supported template references
are translated. Unsupported executors, simultaneous script/command guards,
nonempty env or commandArgs and names conflicting with standard V2 commands
are rejected rather than silently changing behaviour. Such scripts require
manual review. Scripts are never executed by migration.

`migration-script-translation.ts` is the pure translation boundary: given the
effective legacy script dictionary, requested names, reserved V2 names and
legacy package manager, it returns selected names, translated definitions and
warnings. Independent field validators use the shared validation library;
conversion retains the original first-error ordering, including dependent
command/executor, guard and template checks. The project orchestrator still
validates the result with the normal V2 script parser and resolver before
planning or applying the generated project configuration.

The root package manifest, workspace file, lockfile and dependencies are not
changed. V2 workflows use pnpm and its per-package build/test conventions;
review a legacy Yarn/npm project before actually running any workflow.
V2 internal links default to workspace:*; existing dependency properties
are retained. Machine-worker settings, default environment values and
legacy reporting settings are not copied; the report identifies their keys
without dumping values. Custom legacy version paths are rejected.

Dry-run validates the proposed root and bundles through the ordinary V2
workspace loader using an in-memory view; graph validation catches unresolved
links before creating any files. Existing metadata with identical contents
is unchanged; differing roots, bundles and reporters are never overwritten.
All planned files are checked before writes, and the root configuration is
created last. Unexpected I/O failures can still leave partial results,
which status derives directly from the filesystem. --clip has tee semantics.
No legacy files are removed. Use the separate `admin migration complete` command after installing and checking the migrated project.


## Migrate the package manager

After converting the project configuration, move the root package metadata
to pnpm. The version comes from an explicit `--pnpm-version` (exact only),
an existing exact pnpm pin, or the locally installed `pnpm --version`, in
that order. An existing conflicting pnpm pin is never overwritten implicitly.
If discovery fails, install pnpm or supply an explicit version. The native
probe disables Corepack network/auto-pinning and pnpm automatic version
management; no registry version lookup or dependency installation is requested.
Both text and JSON reports identify the selected version source:

```powershell
laoban admin migration package-manager -d path/to/project --dry-run --full --clip
laoban admin migration package-manager -d path/to/project
laoban admin migration package-manager -d path/to/project --json
```

The command creates or updates `pnpm-workspace.yaml` and updates the root
`package.json`. It also creates a managed workspace root template in the
configured V2 folder catalogue (defaults to `.laoban/templates/workspace`)
and registers `template: workspace` in `.laoban/laoban.yaml`. Both root
files are now generated by ordinary Laoban updates; edit their template
sources instead of editing the generated files. For a versioned project the
root manifest version and pnpm publication tag are injected from `version`
and `releaseTag`; existing scripts are literal and are never interpolated.
An unversioned project retains literal version/tag values. The pure
`migration-workspace-template.ts` rules construct the expected root documents,
authored template sources, registration and the literal-version warning together. Only
versioned workspace YAML requests formatting preservation when comments need
to survive injection. Root files are
reported as managed, unmanaged or unknown in migration status, independently
of their current presence on disk. It transfers existing Yarn/npm workspace patterns (including
Yarn's object form); without patterns it uses the converted module directories.
An existing pnpm workspace keeps its other settings, and disagreeing workspace
patterns fail preflight. Review retained glob patterns for unmanaged packages,
ignored modules and generated artifacts. The report gives the module count,
not a guarantee that every glob matches exactly the intended pnpm packages.

Supported Yarn package-name and npm range resolution selectors become pnpm
workspace overrides (e.g. `foo@npm:^1` becomes `foo@^1`). Existing compatible
workspace overrides and root pnpm overrides are merged; contradictory entries,
unsupported Yarn ancestry/protocol selectors and unsupported workspace settings
fail preflight instead of losing or broadening dependency constraints.
The pure package-manager rules validate eligibility before root metadata
acquisition, then root registration eligibility before version selection.
Workspace pattern selection and override reconciliation retain the original
error priority and never mutate source metadata. Existing version discovery,
build-permission and exotic dependency policies are reused.

Root metadata, dependencies, and scripts are otherwise retained, and old
workspaces/resolutions are removed once transferred. Root scripts mentioning
Yarn or Laoban and root dependencies on converted modules are flagged for
manual review. No arbitrary shell text is rewritten.

For pnpm 10.26 or later, migration adds a small default `allowBuilds` policy
for `@parcel/watcher` and `esbuild` in the managed workspace source and
generated YAML. Explicit existing decisions, including version-specific
selectors, take precedence; no other dependencies are approved. Alternate
or older build-policy settings are retained and reported for manual review,
not combined with potentially conflicting defaults. Older pnpm pins are
retained without adding unsupported settings. The text report and JSON
`buildPermissionsAdded` list identify only the newly added defaults.

This migration intentionally updates existing root package metadata and the
V2 root configuration; use Git for rollback. All planned files are observed
and validated before writes. The normal V2 loader and generator preflight
the proposed root template and verify its outputs reproduce the migrated
documents. Pure workspace comparison rules check existing template sources,
registration, serialisation, generated documents and required comments. The
final file actions use exact generated bytes, not just document equality.
Symlinks, spelling aliases, conflicting configurations and changed
targets are rejected. Template sources are create-only; existing differing
files, an already registered root template, a root module, or an unsupported
non-folder catalogue require manual review. Registration is written last.
An unexpected I/O failure can leave partial files; use Git to inspect or
revert them. Once registered, edit the workspace template instead of rerunning
this migration. Dry-run never writes and --clip tees the exact report to stdout
and the clipboard.

Legacy lockfiles, Yarn settings and .npmrc remain unchanged. Credentials are
neither copied nor printed. The command does not import or generate a lockfile,
install packages, run scripts, or modify individual package manifests. After
reviewing the diagnostics, use Laoban 2 update to generate package manifests
and workspace:* links, review the resulting pnpm workspace membership, then
run pnpm install and build/test manually. Review any deliberate override of
workspaceDependencyVersion. Delete legacy package-manager artifacts only after
successful migration validation. Migration status reports the declared root
package manager, pnpm workspace document presence/validity and lockfile presence
directly from the filesystem; it does not infer installation success.

### Package-manager incompatibility diagnostics

`admin migration status` and `admin migration package-manager` share the same
read-only pnpm compatibility checks. Summary output counts warnings;
`status --diagnostics` (or `--full`) identifies the module, manifest, dependency field, name and
source. Package-manager migration displays warnings even without `--full`.
`--json` includes structured `package-manager-incompatibility` diagnostics.
Clipboard output follows the usual tee semantics.

The checks flag URL tarballs, Git sources, local paths/protocols and
other non-standard protocols for manual review. Registry ranges, npm aliases,
workspace links and catalog references are not flagged. URL/Git sources
explicitly chosen at the workspace root are not treated as exotic
subdependencies. Credentials in URL userinfo, query strings and fragments
are redacted in the reports.
An explicit boolean `blockExoticSubdeps: false` in the effective root
`pnpm-workspace.yaml` suppresses the URL/Git incompatibility warnings,
but not local-path or unsupported-protocol warnings. The managed root
template is previewed even before changes are generated; otherwise the
existing workspace file is used. Missing
or unverified settings retain the warnings.

During package-manager migration (including `migration all`), a verified
URL/Git subdependency finding automatically adds `blockExoticSubdeps: false`
when no explicit project policy is present. This is a workspace-wide security
exception to preserve the legacy project's dependency behaviour, not an
allowlist for individual packages. Explicit settings in the workspace YAML,
root manifest pnpm settings and project npmrc are not overridden. Incomplete
manifest previews alone do not justify relaxing the policy. Local dependencies
and unsupported protocols still receive diagnostics.

The migration report (including dry-run and JSON) lists the affected modules,
dependency fields/names and redacted sources. The managed workspace source
contains the same rationale as YAML comments; ordinary update and release-tag
injection preserve them. Root-only URL/Git choices and registry-only projects
do not introduce the setting. Review the annotated sources and security
exception before installation.


Once V2 configuration is available, the normal update planner previews
effective manifests with their resolved template inheritance, properties,
module contributions and file ownership. Existing sample files that update
would preserve are checked as-is. Before then, status checks the literal
declarations in module descriptors and available package manifests as a
best-effort early warning. If an individual module cannot be generated,
a separate incomplete-preview warning is reported and checks continue.
A clean report does not prove that dependency installation will succeed:
external transitive dependencies, lockfile resolution and registry policy
are not simulated.

These are warnings, not blockers. No dependency is moved, replaced, installed
or upgraded, and no package-manager security policy is changed.


### Migrate in one command

```powershell
laoban admin migration all -d path/to/project --dry-run --full --clip
laoban admin migration all -d path/to/project
laoban admin migration all -d path/to/project --dry-run --json
```

`all` runs the same conversion logic as the individual commands in order:

1. Convert module descriptors and version configuration.
2. Convert templates into `.laoban/templates`.
3. Convert project configuration and install standard workflow definitions.
4. Migrate package manager metadata and register a managed workspace root template.
5. Establish a stable project identity and supply missing development configuration.
6. Generate the root and module files using the ordinary V2 update pipeline.
7. Validate and report the resulting migration readiness, cleanup state and diagnostics.

Standalone migration commands suggest the next command when relevant; `all`
omits instructions for stages it has already performed.

The full sequence is planned against an in-memory view of the proposed filesystem.
Even on a fresh V1 project, later phases see earlier phases' proposed files.
`--dry-run` makes no filesystem changes; real execution uses the same plan and
rechecks the native sources, directory listings and targets before the first
write. A preflight failure in any stage prevents all planned writes. A subsequent
I/O failure during application is not transactional: already-written paths are
reported so that Git can be used to review or revert them.

`--full` displays planned file actions and detailed status; `--json` contains
the seven stage reports, root, dry-run flag and number of planned write operations.
`--clip` copies the report while still printing it. Use `--scripts name1,name2`
to opt into legacy scripts, `--test-runner node|jest` to choose the test runner,
and optionally `--pnpm-version` to supply an exact version instead of discovery.
Earlier compatible conversion stages may already exist; existing conflicting
files and already-registered workspace root templates are not silently rewritten.

This command does **not** run pnpm install, build, tests, publish, other scripts,
or remove legacy descriptors, templates or lockfiles. Review diagnostics and Git
diffs before manually installing and testing. Legacy cleanup is separate; see [Complete migration](#complete-migration).

### Development configuration and repair

For a project already migrated to Laoban 2, preview and repair just the
development prerequisites without repeating template conversion, root registration
or managed-file generation:

```powershell
laoban admin migration development -d path/to/project --dry-run
laoban admin migration development -d path/to/project
laoban admin migration status -d path/to/project
```

A valid explicit V2 project name is retained. If the name is missing, the
first non-blank value is chosen from the explicit legacy name, the root
package.json name (including its scope), or the project directory name. The
chosen name is written to `.laoban/laoban.yaml`; subsequent development
migrations preserve it. An explicitly invalid V2 project configuration is
reported rather than silently rewritten. Legacy configuration conversion and package-manager migration can still
be run separately; run the development stage afterwards to complete the
development setup.

Missing `.laoban/init.yaml` and `.laoban/AI_DELIVERY.md` are copied from the
standard project demo. Existing authored files are never overwritten. The
effective task initialization configuration, prompt variables and local
context references are checked using the same rules as task start. Invalid
configuration blocks repair before writes. Remote context URLs are validated
but not fetched. No task, Git commit, machine-local configuration or patch
intake history is created.

Migration readiness also checks these prerequisites: absent files or identity
mean incomplete migration, while invalid task configuration blocks readiness.
Ready for verification is not a guarantee of successful installation, testing
or delivery: normal Git and machine-local intake prerequisites still apply.

### Complete migration

After conversion and development repair, install dependencies and run the
normal V2 check. When you are satisfied with the result, explicitly finish
cleanup:

```powershell
pnpm install
laoban check
laoban admin migration complete --dry-run
laoban admin migration complete
laoban admin migration status
laoban check
```

From another directory use `--directory <project-directory>` (or `-d`).
`--json` emits an exact structured removal plan and the retained items or
warnings; `--clip` works as for other commands. The command does not execute
scripts, install, verify historical check results or commit changes.

Completion uses the current migration inventory and the ordinary V2 readiness
checks. It refuses incomplete, conflicting or invalid conversion, and requires
a nonempty ordinary `pnpm-lock.yaml` before removing an old Yarn or npm lock.
Readiness is not proof that the checks have been run successfully. The explicit
command is the developer's decision to retire the legacy artifacts.

The default plan removes:

- Converted `laoban.json`, `version.txt` and `package.details.json` files.
- Local legacy template descriptors and their declared in-folder source files,
  including resolved local inherited templates. Remove a template directory
  only when every child is part of the removal plan; retain unrelated contents.
  Bundled `@laoban@/` references are virtual, not local deletion targets.
- Old root `yarn.lock` and `package-lock.json`, after the pnpm lock preflight.
- Exact `.log`, `.status` and `.profile` files at the project root and every
  inventoried V2 module, with the same missing-file semantics as
  `file:rmFile(...)`. Missing files succeed; an existing nonordinary entry
  or directory at an expected file path is an error.
- Root `.cache`, `.session`, `coverage` and `testcount` directories, including
  their generated contents if present. Missing directories succeed.

Local inherited legacy configurations and shared template inputs outside their
declared template directory are retained for review, as are unknown files.
`.yarnrc.yml`, `.yarn`, root scripts referencing Yarn or legacy Laoban and
Laoban dependencies require manual review. Review package-manager settings and
change the managed root template source rather than editing generated files.
No secrets or report contents are printed. The command never removes the V2
`.laoban` configuration, sessions or history, nor unrelated child projects.
It refuses symbolic links, special entries and protected project markers in
removal trees, including a template under an independent workspace.

Before any removal, the same V2 loader and generation checks validate an
in-memory post-removal view, including task context files and any newly exposed
legacy artifacts. The planned inputs and file types are rechecked before
non-recursive removal; do not run against a concurrently edited project.
As with other filesystem commands, an I/O error during application is not
transactional. Review the preview and Git diff; commit only when satisfied.
An already completed new-only project with no known legacy artifacts is a no-op.

### Compilation contract and repair

Migration of a TypeScript package template with a tsconfig supplies a default
build script when none of its effective package layers defines one. A legacy
React template or a template declaring noEmit defaults to no-emit type checking. Ordinary TypeScript builds
use the template's tsconfig; if the root declares a single named npm alias of
TypeScript, the migrated emitting build invokes that compiler explicitly.
The standard commands produce `tsc-results.txt` with diagnostics and preserve
the compiler's exit code. The recognised legacy module/template build commands
`tsc`, `tsc -p tsconfig.json`, `tsc --noEmit` and `tsc --noEmit && vite build` gain the report redirection
without changing the type-check-only or conditional Vite behaviour. Arbitrary
custom build commands are retained verbatim; review their reporting contract
manually. The migration does not attempt to translate arbitrary shell scripts.

For a project whose workspace root is already managed, repair the earlier
conversion using the individual stages (rather than repeating package-manager
registration):

```powershell
laoban admin migration convert --dry-run --full
laoban admin migration templates --dry-run --full
laoban admin migration convert
laoban admin migration templates
laoban admin update
laoban admin validate
laoban admin migration status
```

Only template source bytes matching the prior conversion are automatically
replaced. Existing module descriptors must have the same contents as the
prior conversion, and only the build field is edited. Customised conversions
are rejected without overwriting them; review and amend the authored files
manually in that case. Legacy source files are never changed.
Migration readiness checks the proposed package manifests using the same
validator as `admin validate`, and refuses readiness if compile-enabled
modules lack a build script. `status --full` and `--json` expose individual
proposed-manifest findings.
