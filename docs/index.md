---
title: Laoban 2
layout: default
---

# Laoban 2

**Making modular software economical to develop and maintain.**

Laoban manages the shared knowledge in a multi-module software project. Describe
the common configuration once, describe what makes each module different, and
let Laoban maintain the build files and coordinate your existing tools.

It works with your package manager, compiler, test runner and Git repository.
It does not replace them.

## Why Laoban?

- [Why we bother with Laoban](why-laoban.html) — the economics of modularity,
  shared knowledge, engineering quality and AI-assisted development.

## Getting started

You need Node.js 24.7 or later. For a TypeScript project you also need pnpm.
Install a published Laoban 2 release (rather than Laoban 1):

```sh
npm install -g laoban@2
laoban --help
```

The installation command assumes a Laoban 2 release is available to you from
your npm registry.

### Onboard an existing project with AI

[Onboard an existing project](onboarding.html) in three reviewable deliveries:
establish the build and templates, describe the architecture, then assess
quality and technical debt. The existing build system remains authoritative.

```sh
laoban admin onboard status
laoban admin onboard start --clip
```

### Install Windows workers

[Install a Windows worker](worker-installation.html) — copyable PowerShell
commands to provision the share host, enrol fresh PCs, install services and
verify a managed worker pool.

### Working in a project already using Laoban

Open the project checkout and run `laoban` to see its configured scripts. Run
`laoban admin modules` to see its modules. The project's own configuration
determines what compile, test and check mean.

### Creating a new project

For a new TypeScript workspace, start with the packaged example. Run these from
the directory that should contain your new project:

```sh
laoban admin init --list
laoban admin init my-app --demo typescript
cd my-app
laoban admin update --dry-run
laoban admin update
laoban check --build
```

The update creates managed build files. The TypeScript check workflow installs
dependencies through its environment initialiser before validation. Review the
generated files, choose your project's own unique name in `.laoban/laoban.yaml`
and adapt the example modules. Initialisation itself neither installs dependencies
nor creates a Git repository.

### Adding Laoban to an existing project

[Adding Laoban to an existing project](adopting-laoban.html) walks through
adopting an existing workspace incrementally: describe its modules, reuse
its build and test commands, and bring shared files under template management
one at a time. No package manager migration or repository reorganisation is
required.

### Migrating from Laoban 1

If your project already uses Laoban 1, inspect and preview conversion before
writing anything:

```sh
laoban admin migration status --diagnostics
laoban admin migration all --dry-run --full
```

Review the diagnostics before running conversion. It is a migration of authored
configuration, not an installation or test run. See the
[cheat sheet](cheatsheet.html#migration) for the next steps.

## Everyday development

- [Cheat sheet](cheatsheet.html) — common commands, adding modules, templates,
  quality, diagnostics, tasks and patches.

## Cookbooks

- [Scripts cookbook](cookbook.html) — guards, defaults, directories, language
  and OS selection, package managers, composition, ordering and ad-hoc commands.

## Developing Laoban itself

The source repository's README and module READMEs are for developers maintaining
Laoban, including AI contributors. They describe the libraries, their contracts
and how the implementation fits together. This site is for people using Laoban
in their own projects.

These pages cover the current initial Laoban 2 CLI; more detailed
template and quality guides will follow. Use the installed CLI help for
the commands supported by your release.
