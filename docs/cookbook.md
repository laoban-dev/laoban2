---
title: Scripts cookbook
layout: default
---

[Laoban 2 home](index.html) · [Why Laoban?](why-laoban.html) · [Cheat sheet](cheatsheet.html)

# Scripts cookbook

Use these recipes in an existing Laoban 2 project. Put the named script under
the existing `scripts:` mapping in `.laoban/laoban.yaml` — do not create a
second mapping or replace inherited bundles. Names here are deliberately
distinct from standard compile, test and check scripts so you can experiment.

Each recipe can be previewed with `laoban <script-name> --dry-run --full`.
The default module scope runs once per applicable module; a `global:` command
runs once per compatible workspace group. These are ordinary commands, not
JavaScript expressions.

- [Run only when a guard is true](#run-only-when-a-guard-is-true)
- [Run by default unless explicitly disabled](#run-by-default-unless-explicitly-disabled)
- [Run in a different directory](#run-in-a-different-directory)
- [Choose a command by language](#choose-a-command-by-language)
- [Choose a command by operating system](#choose-a-command-by-operating-system)
- [Choose a command by package manager](#choose-a-command-by-package-manager)
- [Run a workspace command](#run-a-workspace-command)
- [Compose scripts](#compose-scripts)
- [Control dependency order](#control-dependency-order)
- [Pass arguments to a script](#pass-arguments-to-a-script)
- [Ad-hoc commands](#ad-hoc-commands)

## Run only when a guard is true

Execute a command only for modules opting in with `demo: true` in their
`module.laoban.yaml`. Missing or false values skip the work.

```yaml
scripts:
  listDemo:
    description: List directories of demo modules
    guard: '${module.demo}'
    script: file:pwd
```

```sh
laoban listDemo --dry-run --full
```

## Run by default unless explicitly disabled

Here every module is eligible unless its descriptor sets `test: false`
(or another falsey value). The guard's default applies only to missing values,
not explicit false or null.

```yaml
scripts:
  testModules:
    description: Show modules eligible for testing
    guard:
      value: '${module.test}'
      default: true
    script: file:pwd
```

For real testing, substitute the appropriate native test command. The standard
TypeScript bundle already has its own workspace-level test selection.

```sh
laoban testModules --dry-run --full
```

## Run in a different directory

To inspect a module's build output, set the command's working directory relative
to the module. The directory must exist when the command actually executes.

```yaml
scripts:
  showDist:
    description: Show build output directories
    script:
      command: file:pwd
      directory: dist
```

```sh
laoban showDist --dry-run --full
```

## Choose a command by language

Use the effective module language (from the selected template or module
metadata). The typed equality guard compares the actual value without
coercion. Unknown or other languages skip both examples.

```yaml
scripts:
  nativeCompile:
    description: Compile modules with their native tools
    script:
      - name: compileTypescript
        command: shell:pnpm run build
        guard:
          value: '${language}'
          equals: typescript
        status: true
      - name: compileJava
        command: shell:mvn compile
        guard:
          value: '${language}'
          equals: java
        status: true
```

This deliberately uses module-level commands. In a pnpm workspace the standard
aggregate compile script is usually more efficient.

```sh
laoban nativeCompile --dry-run --full
```

## Choose a command by operating system

Use `osGuard` for platform-specific commands. The names `windows`,
`linux` and `macos` are recognised; Windows and macOS also accept the Node
platform names `win32` and `darwin`.

```yaml
scripts:
  platformExample:
    description: Run the platform's command
    script:
      - command: shell:echo Windows
        osGuard: windows
      - command: shell:echo Linux
        osGuard: linux
      - command: shell:echo macOS
        osGuard: macos
```

```sh
laoban platformExample --dry-run --full
```

## Choose a command by package manager

Define your project's package manager explicitly as a project property. Do not
assume an arbitrary package manager will be inferred for a custom script.
In an existing project, add the property to its existing `properties:` mapping.
Project properties are available as top-level script variables, so the guard
uses `${packageManager}`, not `${properties.packageManager}`.

```yaml
properties:
  packageManager: pnpm
scripts:
  installDeps:
    description: Install workspace dependencies with the chosen manager
    script:
      - command: global:pnpm install
        guard:
          value: '${packageManager}'
          equals: pnpm
      - command: global:npm install
        guard:
          value: '${packageManager}'
          equals: npm
```

```sh
laoban installDeps --dry-run --full
```

This example assumes one workspace with compatible configuration. Change the
configured property to select npm. Neither command is executed if the guard
does not match. Actual installation can change dependency state and lockfiles.

## Run a workspace command

Use `global:` for a command that operates on the whole workspace, rather
than a separate shell invocation per module. Workspace scope does not by
itself imply exclusive execution.

```yaml
scripts:
  rootDirectory:
    description: Print the workspace directory
    script:
      command: file:pwd
      scope: workspace
```

```sh
laoban rootDirectory --dry-run --full
```

Here the explicit scope is needed because `file:` normally runs per module.
For an ordinary shell command, `global:git status --short` is another example.

## Compose scripts

Reuse named scripts with `script:` rather than copying their command text.

```yaml
scripts:
  inspectDirectory:
    description: Inspect the current module directory
    script: file:pwd
  inspectFiles:
    description: List the module files
    script: file:listDir(.)
  inspectModule:
    description: Inspect module directories and files
    script:
      - script:inspectDirectory
      - script:inspectFiles
```

```sh
laoban inspectModule --dry-run --full
```

By default a step depends on all preceding steps. For independent steps give
them explicit `dependsOn: []`; use named prerequisites to express other
dependency relationships. A failed prerequisite blocks dependent work by
default, while independent work may continue.

## Control dependency order

For commands that must honour module dependencies, use the authored links
rather than directory order. Forward ordering runs dependencies before their
consumers.

```yaml
scripts:
  orderedModules:
    description: Visit modules in dependency order
    linksOrder: true
    script: file:pwd
```

```sh
laoban orderedModules --generational-plan
laoban orderedModules --links-order reverse --generational-plan
```

Reverse ordering is useful when removing dependent resources before their
prerequisites. It may extend a filtered selection to include downstream
modules. Independent work can still run concurrently; the displayed
generations are not global execution barriers.

## Pass arguments to a script

Positional arguments become `args0`, `args1` and so on; they are not
automatically appended to commands. Use the typed template evaluator to
substitute them. This example uses the portable file executor:

```yaml
scripts:
  listSubdirectory:
    description: List a supplied relative subdirectory
    script: 'file:listDir(${args0})'
```

```sh
laoban listSubdirectory src --dry-run --full
```

Use known relative directory names, and validate or quote external values
appropriately before inserting them in shell commands. The template
`shellArg` helper supports a conservative subset of shell arguments.

## Ad-hoc commands

Use `run` when an operation is not worth adding as a named script. The
portable file commands do not depend on Bash or PowerShell syntax.

| Purpose | Command |
| --- | --- |
| Show module directories | `laoban run 'file:pwd'` |
| List module files and directories | `laoban run 'file:listDir(.)'` |
| Preview removing build outputs | `laoban run 'file:rmDir(dist)' --dry-run --full` |
| Preview removing Java build outputs | `laoban run 'file:rmDir(target)' --dry-run --full` |
| Preview removing module dependencies | `laoban run 'file:rmDir(node_modules)' --dry-run --full` |

Removing directories is destructive. Inspect the preview and selection first;
remove `--dry-run` only if you intend to delete those paths. The
`node_modules` recipe selects module directories, not necessarily the
workspace root or a package manager's external store.

For shell commands with Laoban dollar-brace variables, preserve the literal
template until Laoban receives it (single quotes work in Bash and PowerShell).

[Return to the cheat sheet](cheatsheet.html)
