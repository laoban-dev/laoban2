# AI change delivery

When asked to deliver a code change to this project, produce a Laoban change
delivery ZIP. This document describes the format expected by `laoban patch`.
Follow the user's requested scope; the developer, not the AI, decides whether
to receive a delivery, which commits it before running the project check.

## Identify the project and revision

- Read the explicit `name` in the project's root `.laoban/laoban.yaml`.
  Use that exact value for `project`, not a directory or package name inferred
  from elsewhere.
- If the supplied review ZIP contains `.laoban/review.json`, use its genuine
  `commitSha` as `baseRevision` (the full lowercase Git SHA, 40 or 64 hex
  characters). Read its `dirty` flag; if true, state that the snapshot includes
  uncommitted changes and do not claim the patch was verified on a clean HEAD.
- If the revision is unavailable (including older review archives), use
  `baseRevision: null` and a non-empty `baseSnapshot` identifying the supplied
  source. Never invent or use a synthetic local baseline commit SHA.

## Delivery ZIP (version 1)

Create a ZIP with exactly three ordinary files at its root. Do not wrap them in
a folder, include additional members, or include executable scripts.

| File | Contents |
| --- | --- |
| `change.yaml` | UTF-8 YAML metadata |
| `change.patch` | Git-compatible patch, relative to the repository root |
| `commit.txt` | Plain UTF-8 commit message (subject and explanatory body) |

Example metadata for an older snapshot; replace the example values with the
actual project, source and change identity:

```yaml
version: 1
project: '@example/project'
baseRevision: null
baseSnapshot: review-example-2026-01-01-001.zip
thread:
  id: migration
  title: Migration
change:
  id: convert-workspace
  attempt: 1
```

When a genuine revision is known, set `baseRevision` to that SHA instead;
`baseSnapshot` is then optional. Use only the fields shown and the optional `supersedes` and `resolves` fields below. Thread and change
IDs are 1–80 lowercase letters, digits and internal hyphens; the title is
non-empty. A change attempt is a positive integer.

A development thread is continuing work on a subject, not a Git branch.
If the review ZIP contains `.laoban/handover/task.json`, use its exact
project and thread ID/title for every delivery in that development task.
Read `.laoban/handover/FOR_AI.md` for the generated task prompt and context.
The task is the existing development thread, not another delivery identifier.
Reuse its ID for related changes, but give every distinct change a new change
ID and start at attempt 1. On a rebase, keep the same thread and change IDs,
increment the attempt and use the newly supplied source revision or snapshot.
Keep the supersession and resolution lists on a rebase unless the user's intent has changed.

If this delivery replaces or incorporates other distinct changes, declare the
optional `supersedes` list using their exact thread/change IDs (all attempts),
for example:

```yaml
supersedes:
  - migration/convert-workspace
  - review/older-fix
```

Only list changes whose intent is fulfilled or explicitly abandoned by this
replacement. Include any inherited supersessions if consolidating an uncommitted
replacement. A ZIP alone does not supersede anything. Laoban records these IDs
in the replacement commit; once committed, the existing Git history lookup
recognises the old deliveries even when the replacement ZIP is absent or its
check failed. Do not list the delivery's own change ID (increment its attempt
instead), duplicates, filenames or commit subjects.
If a delivery has already been committed but fails the project check, fix
forward with a new change ID in the same thread, starting at attempt 1.
Do not create a development-thread branch or tag; Laoban maintains the local
thread tag during integration.

## Respond to a resolution request

If the `task resolve` prompt provides a `resolves` block, copy the exact
references into `change.yaml`. For example (illustrative values only):

```yaml
resolves:
  - number: 64
    session: 2026-12-26-064-patch-receive
    key: delivery-integration/batch-receive
```

The number is for the developer; the session and key identify the exact failed
delivery. Several references may be listed, one per failed delivery and observation (several keys may share a check
session). Do not
invent references, change their values, or confuse them with supersession.
Preserve references on rebase (including a response to the same logical change).
When fixing forward, retain earlier references only if still addressing them.
Laoban records the relationship when the response arrives, and distinguishes
received, failed and verified responses using its actual check evidence.
The reference alone does not establish that a failure is fixed.

## Preserve line endings

- Follow the project's committed `.gitattributes`. Laoban's default policy is
  LF for ordinary text files on every operating system; preserve binary files
  and explicit file-specific exceptions.
- When rebuilding a temporary Git baseline from a review archive, set local
  `git config core.autocrlf false` before staging the source. Do not change
  global Git configuration. Keep the supplied source unchanged as the baseline.
- Read and write LF-policy text files with LF, including new files, YAML,
  Markdown, source and tests. Avoid editors or shell commands that introduce
  CRLF, mixed endings or encoding changes. Do not renormalise unrelated files
  as part of a feature or fix.
- Use `git ls-files --eol` to inspect the baseline and changed tracked files.
  For LF-policy text with line endings, expect `i/lf` and `w/lf`. If a supplied
  baseline has inconsistent endings, report that separately; do not silently
  rewrite the baseline or obscure a real patch conflict.
- Generate the Git patch without transcoding: use
  `git diff --binary --full-index --output=change.patch` (or a byte-preserving
  equivalent, with `--cached` when diffing staged changes). Do not convert line
  endings in the completed patch or use shell redirection that changes its
  encoding. Keep the full blob identities and binary patch payloads intact.
- Verify with `git apply --check --index` against a clean, unchanged copy of
  the supplied baseline, matching the repository's line-ending policy. If
  it fails, investigate the reason rather than relaxing the check or
  concealing a conflict. Do not claim a successful applicability check
  unless it actually passed.

## Produce and verify the change

- Preserve the original source as the patch baseline. Include new files and
  deletions in the Git diff; use `git diff --binary --full-index` to preserve
  full blob identities for automatic three-way merging
  (use intent-to-add for new files, or diff the correct staged tree).
- Change authored Laoban configuration, templates and module descriptors
  rather than bypassing their generated outputs. Follow project conventions.
- Keep the patch focused; exclude local configuration, secrets, logs,
  dependencies and temporary/build artifacts unless explicitly required.
- New source and tests must conform to the module's declared language. In
  TypeScript modules, write new tests in TypeScript, using typed boundaries
  with existing JavaScript fixtures when necessary. Do not increase an
  architecture or other quality ratchet to make a delivery pass.
- For Laoban's own repository, run `pnpm laoban admin metrics check` before
  packaging and include the result in verification; targeted tests alone do
  not establish that the project's quality gate passes.
- Check the diff against an unchanged copy of the supplied baseline. Run the
  relevant tests and compilation/check when available. Report the commands,
  actual results and any checks you could not run. Do not claim verification
  that did not occur or weaken a check just to make it pass.

Write `commit.txt` as a meaningful subject, blank line and body explaining
the intent, behaviour and verification. It is **not** a `git commit` command.
Do not add the reserved `Development-Thread`, `Change-Id` or
`Change-Attempt`, `Supersedes`, `Resolves`, `Patch-Number` or `Delivery-Zip` trailers: Laoban adds them when committing. The message
must be non-empty, no longer than 32,768 characters, and plain text.

Deliver the ZIP and a concise account of the work and verification. The
developer can inspect and receive it using:

```powershell
laoban patch inbox
laoban patch receive
laoban patch status
```

Receive checks patch applicability before changing the working tree. If the
patch applies, Laoban commits it, advances the local thread tag and then runs
the project check. A patch conflict leaves the working tree unchanged and
produces a new review archive and rebase request. A failed project check
retains the commit and tag; fix forward rather than treating it as a rebase.
Use `laoban patch verify` to retry the check; `patch commit` is for recovery
only, not an ordinary delivery step.
Do not publish, push, sign, or commit on behalf of the developer unless asked.
