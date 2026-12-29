---
title: Why Laoban?
layout: default
---

[Laoban 2 home](index.html) · [Cheat sheet](cheatsheet.html) · [Scripts cookbook](cookbook.html)

# Why Laoban?

## The economics of modularity

Imagine you are writing a graph library for a scheduler. The library has a
cohesive purpose, can be tested independently and would be useful in another
project. Ideally it should be its own module.

But another module often means another manifest, compiler configuration, test
configuration, dependency declaration and release process. Multiply that effort
by a hundred modules and keeping everything consistent becomes an engineering
problem of its own. Eventually it becomes tempting to put unrelated code in an
existing module because it is cheaper.

Laoban changes that trade-off. The architecture can follow the software's
responsibilities rather than the administrative cost of creating a module.

## Describe knowledge once

Consider a TypeScript workspace with four modules:

| Module | Responsibility | Depends on |
| --- | --- | --- |
| graph | Graph algorithms | — |
| outcome | Structured errors and results | — |
| scheduler | Coordinate dependent work | graph, outcome |
| app | The application | scheduler |

The compiler settings and common package metadata belong in a shared template.
The dependencies and any genuinely local differences belong in each
`module.laoban.yaml`. Laoban generates the native build configuration, which
your usual tools still consume.

Changing the common TypeScript settings is now one change to a template and
one update of the workspace, not four independent edits. With hundreds of
modules, this matters even more.

Unlike a scaffolding tool, a Laoban template manages its files throughout the
life of the module. Managed files can be regenerated; samples and developer
source have separate ownership rules so an update does not overwrite ordinary
source files.

## A common vocabulary, not another compiler

A project's scripts say what operations such as compile, test and check mean.
One project might use native pnpm workspace commands; another might use Maven.
You can keep the same names for equivalent development work.

Laoban understands declared module relationships. If graph changes, the
scheduler and app are affected; the independent outcome library need not be
retested solely because graph changed. Make-aware workflows use that knowledge
to request relevant work. Build mode requests all eligible work. Preview the
actual plan before running it.

## Confidence rather than just a green build

Software can compile and pass its tests while becoming harder to maintain.
Laoban can measure declared architecture, code complexity and other quality
indicators. Ratchets recognise existing debt and prevent it from getting worse
without demanding that it all be eliminated first.

The point is not to optimise a score. It is to make engineering deterioration
visible, retain improvements, and use the evidence to decide where to invest.

## AI changes the cost of writing software

AI makes it cheap to propose changes. Establishing confidence in those changes
and managing several conversations at once can become the expensive part.

Laoban supports development tasks, portable patch deliveries, Git integration,
session evidence and independent worker environments. A developer can accept
a proposed change into the shared history, verify its exact revision on a
worker, and continue working. Failed checks are visible and can be addressed by
a subsequent delivery; accepting a commit is not proof that it works.

You remain responsible for design decisions and acceptance. Laoban is not an
AI agent or an issue tracker, and ordinary project commands remain useful
without either feature.

## When is it worth using?

For a project with one or two modules, ordinary language tooling may be all
you need. As the number of modules and the rate of change grow, shared
configuration, dependency-aware work and consistent evidence become valuable.

The objective is simple: make it economical to build maintainable modular
software and cheap to recognise whether a change has succeeded.

[Get started](index.html#getting-started) · [See everyday commands](cheatsheet.html)
