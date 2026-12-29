---
title: Adding Laoban to an existing project
layout: default
---

[Laoban 2 home](index.html) · [Why Laoban?](why-laoban.html) · [Cheat sheet](cheatsheet.html) · [Scripts cookbook](cookbook.html)

# Adding Laoban to an existing project

You do not need to reorganise your repository or change its build tools to use
Laoban. Start by describing what you already have. Then decide which conventions
are worth managing centrally. You can stop after any stage.

This walkthrough uses an existing pnpm TypeScript workspace with two packages,
but the same approach applies to other languages and build tools. Install
[Laoban 2](index.html#getting-started) first. If you already use Laoban **1**,
use the [migration workflow](cheatsheet.html#migration) instead.

## 1. Establish a working baseline

Suppose the repository already looks like this:

```text
my-app/
  package.json
  pnpm-workspace.yaml
  pnpm-lock.yaml
  tsconfig.base.json
  packages/
    core/
      package.json
      tsconfig.json
      src/
    app/
      package.json
      tsconfig.json
      src/
```

The package names are `@example/core` and `@example/app`; the app depends
on core. Both packages already have `build` and `test` scripts in their
package.json files. From the repository root, verify the existing commands:

```sh
pnpm -r run build
pnpm -r run test
git status --short
```

Commit or back up the working project before adding Laoban. Use your own existing
commands if they differ from these. Keep the package manager, lockfile, source
files and CI configuration as they are.

## 2. Describe the project and its modules

Create `.laoban/laoban.yaml` at the repository root:

```yaml
name: '@example/my-app'
description: My existing application
scripts:
  compile:
    description: Run the existing workspace build
    script: global:pnpm -r run build
  test:
    description: Run the existing workspace tests
    script: global:pnpm -r run test
  check:
    description: Build and then test the workspace
    script:
      - script:compile
      - script:test
```

Choose your own project name. The `global:` commands run at workspace scope,
not once per module, so the existing pnpm workspace commands still decide
which packages to build and test and in what order. Laoban does not add an
installation step; the package manager and existing scripts retain their normal
behaviour.

Create `packages/core/module.laoban.yaml`:

```yaml
name: '@example/core'
description: Shared application logic
language: typescript
component: foundation
publish: false
```

Create `packages/app/module.laoban.yaml`:

```yaml
name: '@example/app'
description: Application
language: typescript
component: application
links:
  - '@example/core'
publish: false
```

Use the actual names of your packages. Declare real internal dependencies;
`links`, `devLinks` and `peerLinks` describe runtime, development and peer
relationships respectively. Keep the package manager's existing dependencies
in package.json too: Laoban does not modify them just because you have
authored links. Only use links to other modules known to Laoban.

Components are optional groupings. If you use the example component names,
create `.laoban/components.yaml` to describe them:

```yaml
foundation:
  description: Shared application logic
  dependsOn: []
application:
  description: Application features
  dependsOn:
    - foundation
```

Add Laoban's local execution data to your existing root `.gitignore` (do not
ignore the whole `.laoban/` directory):

```gitignore
.laoban/config.yaml
.laoban/sessions/
.laoban/status/
.laoban/profile/
.laoban/quality/
.laoban/results/
.laoban/cache/
.laoban/state/
.laoban/.history.lock
.laoban/metrics-result.json
.log
```

Check the discovery and dependency graph before introducing templates:

```sh
laoban admin modules
laoban admin module-graph
laoban check --dry-run --full
laoban check --build
```

The preview should show one workspace build followed by one workspace test;
the actual check should give you the same build and test behaviour as before.
These particular scripts always ask pnpm to process the workspace; they are
not an example of per-module incremental compilation. Keep this coarse-grained
workflow until you have a reason to change it.

At this point Laoban knows your modules and can run your existing tools.
There is no template catalogue yet and it owns none of your build files.

## 3. Adopt one shared convention

Choose an existing file that is already substantially the same in several
modules. In this example the packages have a shared TypeScript configuration.
Suppose both existing `tsconfig.json` files contain the following:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist"
  },
  "include": ["src/**/*.ts"]
}
```

Use your actual existing settings, not these illustrative compiler options.
Keep the existing root `tsconfig.base.json` unchanged. If your modules live
at different depths, `${projectOffset}/tsconfig.base.json` can be rendered
using `template: dollarsBrace` on the file declaration rather than hard-coding
the relative path.

Add the following top-level key to the existing `.laoban/laoban.yaml` (keep
the name, description and scripts):

```yaml
templates: templates
```

Create the directory `.laoban/templates/library/`. Copy the agreed common
tsconfig.json into it, and create
`.laoban/templates/library/template.yaml`:

```yaml
language: typescript
files:
  - file: tsconfig.json
    parse: json
```

The `parse: json` declaration allows structured module-specific overrides.
Other ordinary files in this template directory are also managed automatically,
so do not copy the whole existing package directory into it.

Add `template: library` to **only** the existing core module descriptor
at first:

```yaml
name: '@example/core'
description: Shared application logic
language: typescript
component: foundation
publish: false
template: library
```

Preview the selection from the repository root:

```sh
laoban admin templates
laoban admin update --module '^@example/core$' --dry-run --json
```

Check that only the intended module and target are listed. The JSON preview
lists every target and its planned action, including unchanged files. Without
`--json`, update lists creations and replacements and summarises the other
actions. Neither form is a line-by-line diff. Structured JSON output may be reformatted even when its meaning is unchanged.
Apply only when satisfied:

```sh
laoban admin update --module '^@example/core$'
git diff -- packages/core/tsconfig.json
laoban check --build
```

If the generated configuration is wrong, correct the template before continuing.
Git provides the before/after comparison and your recovery point. The update
does not modify package.json, source files or other files outside its managed
targets.

## 4. Adopt the next module and account for differences

Add `template: library` to the app descriptor. If its existing tsconfig differs
from the common one, keep the intentional difference as a contribution. For
example, suppose the app already needs an output directory of `build` rather
than `dist`. The complete app descriptor would then be:

```yaml
name: '@example/app'
description: Application
language: typescript
component: application
links:
  - '@example/core'
publish: false
template: library
contributions:
  tsconfig.json:
    compilerOptions:
      outDir: build
```

Omit the contributions if both existing configs really are the same. The
structured file is generated from the template plus the module's contributions:
nested objects merge, later scalar values override earlier values, and arrays
concatenate rather than replace.

Preview and apply, then check the resulting project:

```sh
laoban admin update --dry-run
laoban admin update
git diff -- packages
laoban check --build
laoban admin update --dry-run
```

The final preview should show unchanged managed files. Review the Git
diff and commit the authored configuration, descriptors, templates and generated
files together. Keep build files committed when a fresh clone needs them before
Laoban is installed.

## 5. Make a shared change once

With both modules using the library template, the common configuration is now
authored in one place. For example, if you decide to generate source maps,
add `"sourceMap": true` to the `compilerOptions` object in
`.laoban/templates/library/tsconfig.json` (not in each package's tsconfig.json).

```sh
laoban admin update --dry-run
laoban admin update
git diff -- packages
laoban check --build
```

Both managed tsconfig.json files now have source maps enabled. The app's
module-specific output directory remains intact. Review and commit this change
separately from adoption, so a convention change is not confused with moving
ownership of existing configuration.

## 6. Decide what Laoban should own

| Intent | Mechanism |
| --- | --- |
| Keep a file entirely developer-owned | Leave it out of the template catalogue |
| Maintain the same file across modules | Put it in the selected template (managed by default) |
| Maintain shared JSON with deliberate module differences | Use `parse: json` and descriptor contributions |
| Supply a starter file without overwriting later edits | Declare `ownership: create-if-missing` on the template file |

Managed files are regenerated, not merged with whatever happens to be on disk.
A later template update can replace an existing managed file. Create-if-missing
files retain existing contents. Removing a file from a template does not delete
the corresponding module file. Do not adopt a file until you have transferred
its necessary settings into the authored inputs.

From here, adopt package manifests or more shared settings only where useful,
replace coarse workspace commands with more selective scripts if needed, and
introduce [architecture and quality checks](cheatsheet.html#architecture-quality-and-diagnostics)
as separate engineering decisions. Laoban's standard demo bundles can be useful
reference material, but you do not need to initialise a demo over your existing
project or run Laoban 1 migration to obtain these capabilities.

The goal is not to convert everything. It is to make the common decisions once
and keep the important exceptions explicit, so both developers and AI can
change the project safely over time.
