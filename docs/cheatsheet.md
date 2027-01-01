---
title: Laoban cheat sheet
layout: default
---

[Laoban 2 home](index.html) · [Why Laoban?](why-laoban.html) · [Scripts cookbook](cookbook.html)

# Laoban cheat sheet

These examples use an installed Laoban 2 at the root of a managed project.
Compile, test, check and publication are project-defined scripts; the standard
bundles provide common implementations. Run `laoban` to see the scripts your
project actually defines.

## Everyday commands

| Command | Purpose |
| --- | --- |
| `laoban` | List project scripts and main commands |
| `laoban admin modules` | List managed modules |
| `laoban admin update --dry-run` | Preview regenerated managed files |
| `laoban admin update` | Regenerate managed files from their authoritative inputs |
| `laoban compile` | Compile impacted modules where the script supports make |
| `laoban test` | Run applicable tests |
| `laoban check --build` | Validate all eligible modules in the selected scope |
| `laoban check --failing` | Retry modules with a latest recorded failure |
| `laoban check --dry-run --full` | Inspect commands and directories without executing |
| `laoban check --generational-plan` | Inspect prerequisite-first groups |
| `laoban admin clean --dry-run` | Preview cleanup of Laoban's local operational history |

Build is not a clean rebuild: native compiler and test caches can still be used.
Make uses Git changes and the applicable dependency ripple; it is not a cache
of the last successful build. Operational clean is not removal of compiled files.

## Selecting modules

| Command | Purpose |
| --- | --- |
| `laoban check -m '^@example/graph$'` | Select a particular logical module |
| `laoban check -c '^foundation$'` | Select a component |
| `laoban check --folder '^modules/shared/'` | Select workspace-relative directories |
| `laoban check --all --build` | Remove the implicit current-module restriction and request full validation |
| `laoban check --workers 4` | Limit local scheduler concurrency |

Selectors are case-sensitive regular expressions. From within a module the
implicit selection is that module; explicit selectors intersect. Dependencies
or shared workspace steps may extend the actual work. Preview when unsure.

## Adding a module

1. Choose an existing similar module and inspect `laoban admin templates`.
2. Create the new directory and copy or write its `module.laoban.yaml`.
3. Give it a unique logical name, purpose, component and template.
4. Declare its internal dependencies using `links`, `devLinks` or `peerLinks`.
5. Preview `laoban admin update --dry-run` and then run `laoban admin update`.
6. Add the module's source and tests and run the appropriate validation scripts.

For example, with the TypeScript demo's `library` template and a declared
`shared` component:

```yaml
name: '@demo/graph'
description: Reusable graph algorithms
component: shared
template: library
publish: false
```

## Changing a dependency or template

- Shared dependency or compiler setting: edit the appropriate source template,
  commonly in `.laoban/templates/<name>/`.
- One module's external dependency: edit its `contributions` in
  `module.laoban.yaml` under the target file (for example `package.json`).
- New managed file: add it to the template and its descriptor where required.
- Check the effective templates with `laoban admin templates`.

Preview and run update afterwards. Do not edit a generated manifest as the
source of shared configuration: the next update may replace it.

## Architecture, quality and diagnostics

| Command | Purpose |
| --- | --- |
| `laoban admin components` | Inspect components |
| `laoban admin module-graph` | Inspect declared module relationships |
| `laoban admin architecture --summary` | Count enabled architecture findings |
| `laoban admin metrics check` | Measure and evaluate configured quality policies |
| `laoban admin metrics ratchet --tighten` | Explicitly accept improvements to existing ratchets |
| `laoban admin debt --summary` | Summarise recorded qualitative findings |
| `laoban admin status` | Inspect recorded status |
| `laoban admin profile` | Inspect recorded timings |
| `laoban admin sessions` | Find previous execution sessions |
| `laoban admin log` | Read the latest session's logs |
| `laoban admin zip` | Archive the current source for review |

Tightening a ratchet changes authored policy; review and commit that change.
An ordinary quality check does not tighten the baseline.

### Architectural dependency policies

Declare your own roles and their permitted direct dependencies in
`.laoban/laoban.yaml`. For example:

```yaml
architecture:
  roles: [domain, adapter, test]
  requireRole: true
  requireComponent: true
  roleDependencies:
    domain: [domain]
    adapter: [domain, adapter]
    test: [domain, adapter, test]
  componentGraph:
    excludeRoles: [test]
```

In `.laoban/metrics.yaml`:

```yaml
architecture:
  membership: {enforcement: gate}
  role-dependency: {enforcement: gate}
  components: {enforcement: gate}
```

The role matrix checks all authored scopes; every role needs a row.
`componentGraph` selects observed component edges only. Add
`includeScopes: [production, peer]` to omit development links, or use
`excludeScopes: [development]`. Role exclusions remove edges to **and** from
those roles. Omit the selector for the original all-links component graph.
Unknown links, membership, authored component definitions and module cycles
are checked independently. Run `laoban admin architecture --by module` to see
the forbidden module and role pairs; `laoban admin quality check --json` shows
measurements and enforcement decisions.

### Physical ownership and required module files

```yaml
# .laoban/components.yaml
core:
  description: Reusable core
  directories: [modules/core]
  dependsOn: []
```

```yaml
# .laoban/laoban.yaml
architecture:
  requireComponent: true
  requiredModuleFiles: [README.md]
```

```yaml
# .laoban/metrics.yaml
architecture:
  membership: {enforcement: gate}
  component-ownership: {enforcement: gate}
  required-module-files: {enforcement: gate}
```

Ownership requires explicit, non-empty directory lists for all declared
components. Roots include their descendants, with exact case and slash
separators; `.` permits the whole workspace. Required paths are literal paths
relative to each module, including test and root modules. A directory or
missing file does not satisfy the requirement. Neither check reads source
contents or loads a language adapter. Use `laoban admin architecture --by module`
or `laoban admin metrics check --json` to see findings and enforcement.

## Tasks, deliveries and workers

| Command | Purpose |
| --- | --- |
| `laoban task start "Architecture"` | Prepare task context and source archive |
| `laoban task list` | List development tasks |
| `laoban task restart architecture` | Prepare fresh context for an existing task |
| `laoban patch status` | Inspect incoming deliveries and outstanding attention |
| `laoban patch receive` | Apply and commit eligible deliveries, then check |
| `laoban task resolve 64` | Prepare correction context for a failed delivery (example patch number) |
| `laoban admin worker start --name build-1` | Start a named environment worker |
| `laoban admin worker list` | Inspect worker capacity and current work |

Receive integrates changes into Git; failed verification does not undo the
commit. Review incoming deliveries before receiving them.

## Versioning and publishing

| Command | Purpose |
| --- | --- |
| `laoban admin update --minor --dry-run` | Preview a coordinated version bump |
| `laoban admin update --minor` | Bump the minor version and regenerate managed files |
| `laoban admin update --major` | Bump the major version |
| `laoban release history` | List local version tags and revisions |
| `laoban release show 2.4.0` | Inspect the changes introduced by a tagged release |
| `laoban release changes --since 2.3.0` | Compare HEAD with an earlier release |
| `laoban release patch 300` | Find local releases containing a patch recorded in Git or retained sessions |
| `laoban release changes --prompt --clip` | Copy all commit descriptions for AI drafting only (no delivery handover) |
| `laoban publish --dry-run` | Preview the configured publication workflow |
| `laoban publish` | Execute publication (including configured Git and registry effects) |
| `laoban verifyPublish --build` | Check published versions for eligible packages |

| Command | Purpose |
| --- | --- |
| `laoban release notes prepare` | Create a review ZIP and automatically copy AI instructions to return a downloadable Laoban release-notes delivery ZIP |
| `laoban release notes prepare --version 2.5.0 --since 2.4.0 --json` | Inspect the exact evidence for the intended release |
| `laoban patch receive` | Integrate the reviewed release-notes delivery at `docs/releases/<version>.md` |

These publication examples assume the standard npm-oriented workflows. Set the
version separately; publication does not automatically bump it. Review Git
status, credentials and registry settings before publishing.

## Onboarding an existing project

| Command | Purpose |
| --- | --- |
| `laoban admin onboard status` | Inspect build candidates and existing metadata |
| `laoban admin onboard start --clip` | Commit minimal configuration and prepare the AI starter ZIP |
| `laoban patch receive --defer-check` | Receive a delivery without starting verification |
| `laoban patch verify` | Verify the integrated revision |
| `laoban task restart "Onboarding"` | Prepare fresh context for the next stage |
| `laoban admin onboard remove --dry-run` | Preview removing Laoban metadata |
| `laoban admin onboard remove` | Remove metadata, retaining native build files and source |

See the [onboarding guide](onboarding.html) for the three stages and safety rules.

## Migration

For a project without Laoban, see [Adding Laoban to an existing project](adopting-laoban.html).

For an existing **Laoban 1** project:

```sh
laoban admin migration status --diagnostics
laoban admin migration all --dry-run --full
laoban admin migration all
```

Review generated knowledge and lockfiles, install dependencies and validate
the migrated project before removing legacy files. Preview cleanup with
`laoban admin migration complete --dry-run`. Do not remove legacy metadata
until the new project has been checked.
