---
title: Onboard an existing project with AI
layout: default
---

[Laoban 2 home](index.html) · [Why Laoban?](why-laoban.html) · [Cheat sheet](cheatsheet.html)

# Onboard an existing project with AI

Laoban supplies the repeatable machinery. AI proposes the engineering conventions,
and you decide which ones to accept. You can introduce Laoban without changing
your language, build tools or package manager.

This workflow is for an existing Git repository with at least one commit and a
clean working tree. First run its ordinary build and tests, and commit the
working baseline. Projects already using Laoban 1 should use
[the migration workflow](cheatsheet.html#migration). You can also
[adopt Laoban manually](adopting-laoban.html).

## Inspect and start

```sh
laoban admin onboard status
laoban admin onboard status --full
laoban admin onboard start --clip
```

Status works without Laoban configuration. It inspects tracked and non-ignored
source candidates such as package.json, TypeScript configs, Maven, Gradle,
.NET, Rust, Go and Python manifests. The possible languages and package
managers are hints, not a prescribed architecture. Nested Git repositories
and Laoban project boundaries are excluded. Use `--json` for the inventory.

Start automatically chooses the project name from the root package manifest
if present, otherwise from the repository directory. It creates only the
bootstrap: root project identity, normal task configuration and delivery
instructions, review keep rules and a marked block of Git ignore rules.
It commits these files, creates a normal Onboarding development task, creates a
review ZIP and prints the prompt (also copied with `--clip`). It neither
generates modules nor runs the build. The starter archive also includes reference
configuration and templates from the packaged TypeScript demo, not installed
files.

Review the archive before sharing it with an AI, particularly in projects which
have not yet established good ignore rules. It uses the ordinary review ZIP
source filter, not a secret scanner. Upload it and paste the prompt.

If archive preparation fails after committing the bootstrap, retry
`onboard start` before changing the committed configuration. If the task is
already registered, use `task restart "Onboarding" --clip` instead. No duplicate
bootstrap commit is needed.

## Stage 1 — Project setup

The AI inspects your real project, proposes the root configuration and templates,
describes modules and internal dependencies, and establishes compile, test
and check scripts using your existing tools. It preserves intentional
module-specific differences and the application behaviour. You agree the
conventions before making them authoritative.

The AI returns a normal delivery ZIP, which you can review and receive:

```sh
laoban patch inbox
laoban patch receive --defer-check
laoban admin update --dry-run
laoban patch verify
```

Use the deferred check when setup requires a separate dependency installation
or manual review. The delivery is committed but not marked verified. Make
any agreed follow-up changes through ordinary deliveries, then verify. Native
build files must remain usable and the normal project check should pass.

Once the stage is accepted, prepare fresh context in the same task:

```sh
laoban task restart "Onboarding" --clip
```

Upload the new archive and prompt. Do not reuse the original revision for
the next stage.

## Stage 2 — Architecture

The AI proposes component responsibilities, module membership and allowed
component dependencies in `.laoban/components.yaml`. It should identify
existing violations instead of silently changing the code to eliminate them.
You review the intended architecture and receive a separate delivery.

```sh
laoban patch receive
laoban admin components
laoban admin architecture --summary
laoban task restart "Onboarding" --clip
```

Resolve failed verification through the ordinary task/patch workflow before
proceeding. Upload the fresh archive for stage 3.

## Stage 3 — Quality and technical debt

With an agreed architecture, the AI assesses technical debt, proposes the
review vocabulary and inventory, and measures relevant supported quality
metrics. Use monitor mode when evidence is unavailable; establish ratchets
from real measurements rather than guesses. This stage records the starting
position without attempting to fix every historical problem.

```sh
laoban patch receive
laoban admin metrics check
laoban admin debt --summary
```

Each stage is a different change in the same task, with a current review
revision. The prompt describes the sequence; integration and verification
use ordinary task and patch commands. Onboarding status reports filesystem
evidence, not a separate workflow database or proof of quality.

## Remove Laoban

If you decide Laoban is not useful, stop any active Laoban commands and workers
using the checkout and commit or otherwise save your work. Preview removal:

```sh
laoban admin onboard remove --dry-run
laoban admin onboard remove
git status --short
git diff
```

Removal deletes the repository-root `.laoban/` tree (including local sessions,
templates and task state), the discovered V2 module descriptors and Laoban
keep/ignore files, the Laoban rules in the root .gitignore, and local
`laoban/thread/` tags. Tags are repository-wide Git references. Active
sessions, pending delivery receipts, unsafe metadata entries and dirty
working trees are refused. Do not run concurrent writers during removal.

Your current generated manifests and compiler configurations become
developer-owned. Source, native build tools, lockfiles, Git history and
independently managed nested projects remain. Exported review ZIPs, user
logs and other files outside the known Laoban metadata are retained; move
or delete them yourself if no longer wanted. Removal does not reconstruct
older versions of generated files or rewrite history. Review and commit
the removal yourself.

The value of Laoban is the knowledge you choose to maintain, not a requirement
to use it forever.
