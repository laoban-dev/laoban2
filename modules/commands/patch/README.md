# AI change delivery

AI contributors should follow [the project delivery guide](../../../.laoban/AI_DELIVERY.md), shipped with every built-in init demo.

A development thread is continuing work on a subject, not a Git branch. Deliveries
are integrated into the current checked-out branch before quality verification. Local
lightweight tags under `laoban/thread/` identify the last successfully delivered
commit of each thread. They are mutable, not release tags; Laoban does not push them.

## Onboard an existing repository

```sh
laoban admin onboard status --json
laoban admin onboard start --clip
laoban admin onboard remove --dry-run
```

The onboarding command family is composed with the ordinary patch services.
The pure inventory/ignore rules are in `onboard-model.ts`; acquisition is
through `OnboardAccess` and existing configuration ports. The native Git
adapter supplies tracked/nonignored source paths, exact-path staging and
compare-and-delete of thread tags. Nested projects and linked ancestors
are excluded. The status view reports candidates, not inferred module graphs.

Start requires an idle, clean Git repository with an existing HEAD and no
Laoban project metadata. It derives identity from the root package manifest
or repository name, obtains the existing packaged task-init and delivery
guide, creates only the root seed and keep/ignore rules, stages those exact
files and commits. It then calls the existing task handover with a
revision-derived onboarding thread ID (a later onboarding after removal
does not reuse old delivery identities). If the archive fails after the
commit, retry against that unchanged bootstrap. A registered thread uses
ordinary task restart, which appends the specialised onboarding instructions
again. The prompt requests separate project setup, components and debt
deliveries, with a fresh review archive after each received stage.
No separate onboarding registry or check bypass exists: use
`patch receive --defer-check` and `patch verify`.

Remove plans the known metadata with the existing checked removal port,
refuses active sessions, pending deliveries, nonordinary metadata and a
dirty tree, and removes only the local Laoban namespace and thread tags.
It does not remove generated native files, independently managed nested
projects, exported archives or Git history, nor does it commit removal.
Like operational cleanup it requires that no other Laoban/Git writers are
running; the delivery lock itself belongs to the tree being removed.

The native CLI onboarding integration tests exercise initial acquisition,
bootstrap/clipboard/review identity, deferred and ordinary receives, task
restart, preview/removal, refusal and archive failure recovery.

## Start a development task

```powershell
laoban task start "Remote Workers"
```

This creates an ordinary development thread and a review ZIP with
`.laoban/review.json`, the current selected source, the generated task prompt
(`.laoban/handover/FOR_AI.md`), and its exact project/thread identity
(`.laoban/handover/task.json`). The AI prompt is copied to the clipboard automatically. Paste it into a new
AI conversation and attach the ZIP without extracting it. If clipboard access
fails, the prompt is printed for manual copying. Omit the global `--clip`
option, which copies stdout rather than the task prompt.
No new task registry, Git branch or tag is created. The thread tag is set by
the first integrated delivery. A duplicate derived ID is rejected; supply
`--id another-id` to distinguish unrelated tasks with the same title.

The project owns `.laoban/init.yaml`:

```yaml
parents:
  - bundles/shared-init
prompt: |
  We are working on ${project}. Our task is ${task}.
  Deliver changes in development thread ${taskId}.
productDescription:
  - type: google-doc
    title: Product description
    url: https://docs.google.com/document/d/EXAMPLE/edit
deliveryInstructions:
  - type: file
    path: .laoban/AI_DELIVERY.md
guidance:
  - type: text
    text: Prefer simple changes and regression tests.
```

Parents use the ordinary configuration discovery graph, including canonical
identity, extension inference, parent order and cycle detection. The last
defined prompt wins. Named context lists append in parent-first order; a
diamond's common parent is included once. Section names are extensible.
File paths are slash-separated and project-root-relative even in inherited
fragments; selected ordinary files are copied into
`.laoban/handover/context/` even if the normal review filter excludes them.
Google Docs sources generate read instructions and links, not downloads;
the receiving AI must have permission to read them. Unknown source types,
missing local files and unknown prompt substitutions are errors. A failed
context or archive acquisition does not register a thread. The archive is
created outside the integration lock.

## Restart an existing development task

```powershell
laoban task restart "Remote Workers"
laoban task restart remote-workers
```

Use this when the original AI conversation is lost or you want a fresh one.
The command matches an exact thread ID first, otherwise a literal
case-insensitive title. Ambiguous titles require an exact ID; unknown tasks
require `task start`, and closed threads must first be reopened with
`laoban patch thread reopen <id>`. Duplicate starts remain errors.

Restart reuses the current initialisation configuration, current source ZIP
and existing project/thread identity. The handover contains up to ten recent
recorded deliveries (with commit messages and historical outcomes), current
outstanding actions from the shared attention view, and up to ten recent
resolution activities for the selected task. It distinguishes historical
failures from current outstanding work. The restart is not a resolution
request: use `task resolve` for the exact original patch and references.
The source capture is not under the integration lock; if HEAD changes while
preparing the restart, retry for current context.

Both start and restart record ordinary `task-start` / `task-restart` sessions
with project/thread identity and the archive path on success. Failed
preparation does not claim a successful handover. Restart neither writes the
thread registry nor changes Git, patch numbers, tags, check results or
resolution evidence. The old conversation may still deliver under the same
thread and normal intake rules apply. A handover records preparation, not
upload, paste or AI conversation liveness. There is no additional task store
or cache; session evidence is acquired through the existing semantic port.

## Receive a delivery

In machine-local `.laoban/config.yaml` (not committed):

```yaml
patches:
  directory: C:/Users/you/Downloads # default: home directory / Downloads
  gitHistoryDepth: 10              # recent commits inspected first
  scanLimit: 20                    # newest ZIPs inspected
workers:
  dispatch: true                   # send checks to environment workers
```

Automatic discovery considers ordinary ZIP files (case-insensitive extension),
newest modification time first, up to `scanLimit`. The ZIP
central directory is inspected for a root `change.yaml` without extracting
contents. Unrelated archives are ignored, and recognised malformed deliveries
are diagnosed. Inbox hides committed, superseded and other-project deliveries
by default; `--all` includes them within the same scan window. Explicit `--file`
bypasses the discovery scan window. A delivery is identified by its archive contents,
not its filename.

Relative directory settings are resolved against the repository root. The project
identity is the explicit `name` in the root `.laoban/laoban.yaml`.

```powershell
laoban patch receive
laoban patch status
laoban task list
laoban task status
laoban task status "remote.*workers"
laoban task resolve
laoban task resolve -1
laoban patch threads
laoban patch thread my-thread
laoban patch status --all
laoban patch status --json
laoban patch threads --all
laoban patch receive --file C:/Users/you/Downloads/my-change-patch.zip
laoban check --all
laoban patch thread start my-thread --title "My development thread"
laoban patch thread close my-thread
laoban patch thread reopen my-thread
```

`status` is the attention list: the current HEAD verification state, incoming
deliveries ready to receive, rebase requests, interrupted receipts and unresolved
verification evidence, including unfinished integration, pending checks and recorded
worker offers. A progress event is not process liveness: an unfinished local
check is pending, and a rejected admission requires rebase even if handover
creation or session finalisation did not complete. The default view separates attention, incoming, in-progress and
prepared handovers, followed by recent verified deliveries. The task, commit
subject and next action identify what the developer needs to do. Use `--full`
for exact revisions, session IDs, diagnostics and archive paths,
or `--json` for structured evidence.

Patch numbers identify logical changes while their delivery sessions remain.
The existing short Git transaction lock protects allocation from the durable
`.laoban/state/patch-ids.json` counter. It contains
only `version` and `next`; the assigned number belongs to the delivery
session. On upgrade, the next receive migrates retained assignments from the
old registry into the existing session event logs before replacing the map
with the counter. This works even when there are no new ZIPs. Keep the counter
during cleanup; gaps after an interrupted allocation are harmless. Rebases and
verification retries reuse numbers from retained sessions. When those sessions
are deliberately deleted, the association is lost; a later attempt receives
a fresh number, never a recycled number. Unattempted incoming ZIPs are unnumbered.

`laoban task status` shows the current HEAD, each active task's latest
delivery and recorded outcome when there is no outstanding work. Tasks with
outstanding work show one row for every action and its delivery, newest session
first within each task. Patch filenames and commit subjects identify the work.
Compact tables limit filenames and first-line commit subjects to 36 characters,
with an ellipsis for clipping. Subjects prefer a word boundary; filenames
retain their identifying suffix. Use `--full-message` to see the original
message (including its body), or `--full` for detailed evidence and filenames.
Shared checks refer to other patch numbers rather than long filenames.
Recent recoveries are ordered by the verification event, then delivery session.
Standalone failed checks name only planner-supported candidates; otherwise
they remain project actions with a log command, not arbitrarily attributed
to the last commit. An unfinished
check is not evidence of a running process; verify when no check is running.
Resolution prompts prepared for the clipboard are not proof that a conversation
has received them. Recent recoveries remain visible. Use `--all` to include
closed tasks without outstanding work, `--full` for detailed histories, or
`task status [pattern]` for matching task titles or thread IDs (case-insensitive
regex) and their recorded patch attempts, revisions and resolution sessions.

`laoban task resolve [number]` selects an outstanding failed delivery, prepares
the relevant evidence and copies an AI handover prompt to the clipboard.
Without a selector, it selects the latest outstanding failure whose handover
has not yet been copied successfully. Repeated calls advance through the
unrequested investigations. Once there are no new requests, the command leaves the
clipboard unchanged. Explicit patch numbers, exact session IDs and relative
selectors (`-1` selects the previous outstanding failure, `-2` one further
back) can still regenerate a prepared handover.
For a failed check it uses the compact report when available and ensures a
source review ZIP is available if needed. For conflicts it reuses a clean current source archive or
regenerates it, preserving the original patch and manifest when available.
The terminal states what to upload and where to paste. Do not combine with
`--clip` (resolve copies its own prompt). Each resolution request is an ordinary
`task resolve` session; success records clipboard preparation, not that the
developer actually uploaded it. A clipboard failure remains actionable, and
requests can be repeated. A replacement attempt or later check has its own
evidence, so an older handover does not hide new failures.

A rebase request recorded with its logical identity remains visible even if its
download disappears; a replacement attempt or reachable integration/supersession
removes the old request. Legacy sessions without identity are not guessed.

A clean, stable full `laoban check --all` on a descendant resolves earlier
verification failures. Partial successes and checks whose HEAD moves are not
proof of the whole revision. Historical verification still exists; `patch status
--all`, `--last N` and `--failed` show the existing delivery session table.
Use `--json` with either view. A dirty working tree or a moving HEAD is explicitly
inconclusive. A check failure is project evidence, not attribution of blame to
a particular patch. Reuse the session ID with `laoban admin log --session ID` and
`laoban admin profile --script test --timeline --session ID`.

The old `inbox`, `verify`, `commit` and `discard` commands remain available for
compatibility or recovery, but are not in everyday command help.


`inbox` is read-only with respect to the working tree and index. It distinguishes
applicable, conflicting, integrated, apparently present, pending, superseded,
closed-thread, wrong-project and invalid packages. It searches recent Git history
first, then older reachable commits by change ID, including exact
`Supersedes: thread/change` trailers. Supersession is effective only when a
replacement commit is reachable from HEAD, regardless of its later verification
outcome. It applies to all attempts of the named logical change in the same
project. A newer, uncommitted or conflicting ZIP does not suppress a distinct
change. The replacement need not remain in Downloads. Use `inbox --all` or
`receive --file <path>` to see the superseding commit; explicit receive of an
already-superseded delivery is a successful no-op, not a rebase. For a conflicting delivery
without trailers, the recent history window is also searched for a stable Git
patch ID or matching commit subject. A matching patch ID is shown as already
applied; a matching subject alone is shown as likely already applied, not proof.
Neither is automatically rebased. Ordinary receive silently skips proven historical matches; subject-only matches remain visible and direct the developer to task resolve. Use receive --full, receive --file, or inbox --all to inspect the recorded proof. When nothing new requires intake, receive reports "No new deliveries." A clean applicable patch is never suppressed
solely by a subject match. The default text displays filename and commit subject
first; `--full` adds manifest, path and applicability details. Completed receives repeat the delivery filename and commit subject after the check or rebase report. The latest delivered filename is recorded in the local thread registry, so `patch verify` repeats it even after the downloaded ZIP is removed. Older receipts fall back to a unique exact commit-message match in the configured scan window; if unavailable, the filename is explicitly unknown. An ordinary review ZIP is not
a delivery. `receive` takes a snapshot of the configured scan window and integrates
all outstanding deliveries oldest modification time first (arrival order). It
retains only the highest attempt for each logical change. Previously requested
rebases are not repeatedly generated for the same attempt; use `--file` to retry
explicitly. `--file` selects a specific delivery. Different payloads claiming the
same change and attempt require explicit selection. Conflicts do not stop
independent deliveries; a dirty tree or interrupted transaction may require
recovery before further integration.

Batch receive separates successful integration and definitive verification
from outstanding attention and actual failures. A present or subject-only
match, a closed task found during discovery, or an invalid discovered archive
requires attention but does not fail independent intake. Deferred or
inconclusive verification is not counted as verified. The summary reports
integration and proof separately from attention and failures. Receive
returns zero when no operation failed, even if attention remains. A rejected
rebase attempt, failed check, unsafe Git transaction, or failed explicit
selection retains its nonzero exit code; already requested rebases remain
quiet. Use task resolve to inspect outstanding actions.

`receive` requires a clean working tree and index, a checked-out branch and no
Git operation underway. It validates the package and first checks ordinary Git
applicability against current HEAD. If the patch is not directly applicable and
history does not identify an already integrated change, Git attempts a three-way
merge in a temporary index seeded from the inspected HEAD. Before merging,
Laoban omits whole regular-file additions or modifications only when the
current Git path, full destination blob ID and file mode match the delivery
exactly, and Git confirms that those sections can be reversed in the temporary
index. Abbreviated hashes, partial hunk matches, mode changes and ambiguous
rename/copy operations are not evidence. The receive output counts already
present files; `--full` lists them. The original delivery remains unchanged
for history and any rebase archive. A clean merge is
converted to a binary-safe delta, checked against the live workspace, and its
staged tree verified before committing. Conflicts never enter the real index or
working tree. A genuine unresolved conflict (or unavailable base blob that
prevents merging) produces a rebase archive with Git diagnostics and any
unmerged filenames. No-op merges are reported as present, not empty commits.

The inbox/status can recognise an automatically mergeable delivery as ready;
the merge probe writes only temporary index data and ordinary Git objects, not
the real index, branch or working tree.

The transaction stages only the resulting patch and **commits it immediately**, adding delivery
trailers and updating the local thread tag. It releases the repository transaction lock after committing and updating
receipt/thread metadata. With worker dispatch disabled, Laoban integrates all
eligible deliveries in the batch first, then invokes the ordinary project `check`
script once against the final revision in the **original working directory**.
Every integrated delivery retains its own commit and session, and status identifies
which other deliveries were included in the shared check. A conflict is excluded;
an interrupted receipt or dirty tree defers verification until recovery. With
`workers.dispatch: true`,
it offers each committed SHA to the existing environment worker dispatcher
and immediately continues intake; multiple checks can be outstanding. The
command waits for all launched checks before returning one aggregate exit status.
Ordinary receive output names each delivery once, then shows the shared check
revision or individual worker assignment and outcome. Use `patch receive --full`
for commit subjects, full SHAs and the shared member list; those details also
remain in the delivery sessions. Retry attempts and failure handovers remain
visible in ordinary output.
No alternative local checkout, dependency installation, or prerequisite validation
is added. Each delivery has its own session, visible from another terminal with
`patch status`; `--all` includes completed sessions.
Other terminals can receive and commit while a check runs. Concurrent Git
transactions wait briefly (up to 30 seconds) for the lock. Inbox discovery, ZIP
reading, verification and archive creation are outside it.

A local check sees the live working tree; it is not an isolated revision proof.
A worker check instead verifies the requested revision with definitive SHA evidence.
If HEAD changes before or during the check, its recorded state is inconclusive
even if the check command passes. An older check cannot overwrite the state of
a newer delivery. Live progress is recorded as events in the existing delivery session.

A failed check returns a failure status but retains the commits and thread tags:
fix forward with a new change ID. A failed shared check marks its members as
failed together without attributing the failure to any one patch; it produces
one shared failure report and handover. Its evidence identifies the actual
checked revision, not a claim that the intermediate commits passed or failed
independently. It automatically creates a normal review ZIP
of the current working tree, with `.laoban/handover/FOR_AI.md` and only this check's
existing session evidence (up to 16 MiB; omitted paths listed). Review logs
before sharing. `verify` invokes the same check on the current delivered HEAD.

Applicability is strict by default. If a Git text patch fails solely because
its hunk line endings differ from the target, the Git adapter retries with
matching LF or CRLF endings, independently for each file. The complete patch
must still pass Git's strict index check; other whitespace and binary data are
not rewritten. Genuine conflicts still require a rebase.

If applicability fails, receive releases the lock, leaves the tree unchanged
and generates a normal review ZIP of the current working tree, with the
original patch, manifest, commit message and rebase instructions.
The rebased delivery retains
its change ID and increases the attempt; a fix to committed software is a new change.
A previously recorded rebase request is shown in inbox and in `receive --full` as
`REBASE ALREADY REQUESTED`. Ordinary receive silently skips the recorded attempt
and continues with new deliveries; the outstanding rebase remains in status.
A newer attempt is eligible for integration. Receive identifies each attempted
delivery by task, persistent patch number and attempt. A local shared check
lists all included deliveries and prints phase durations inline when phases
do not overlap.
The review ZIP contains rebase instructions, original manifest, patch and commit
message inside `.laoban/handover/`, so it can be uploaded without copying terminal output.

`threads` lists active threads, incoming unregistered threads and threads with
outstanding work, with last delivery and specific attention items. It omits
closed threads without outstanding work unless `--all` is supplied.
`thread <id>` also works before the first delivery and includes outstanding
work, session IDs and handover ZIP paths where available. `thread start` opens a named thread before any delivery.

The developer-facing lifecycle commands are:

```powershell
laoban task list
laoban task close "Remote Workers"
laoban task reopen remote-workers
```

`task list` shows task titles, exact IDs and lifecycle state only: active
tasks first, then closed tasks, alphabetical by title within each group
(with ID as a tie-breaker). The console shows Live tasks and Closed tasks
sections with counts and omits empty sections. `--json` emits the same ordered identities and
states. Listing reads the existing thread registry and recognised thread
tags without inspecting delivery ZIPs, verification or session history.
Use `task status` for outstanding work and verification.

Close and reopen use the existing thread registry and repository transaction lock. An exact
thread ID takes precedence; otherwise the title must match literally,
case-insensitively and unambiguously. If several tasks share a title, use the
ID. Unknown tasks are rejected. Repeated close or reopen is safe. Closing
prevents new receipts; reopening makes the thread eligible again. Neither
command deletes the thread, changes Git tags or clears recorded delivery or
verification evidence. Closed tasks remain visible in `task status --all`
and may still appear in attention views when work is outstanding.

The existing `patch thread close <id>` and `patch thread reopen <id>`
commands remain supported with their exact-ID syntax.

An unknown thread is announced and registered upon successful commit. Existing
thread tags are recognised as active until explicitly closed. Thread identity and lifecycle live in worktree-local Laoban state; check
outcomes come only from retained sessions. Tags remain lightweight,
mutable local markers. `thread <id>` shows commits and the file diff summary since
that thread's last delivery. No branches or pushes are created.

`commit` is a recovery command, not a normal step. An interrupted delivery can be
recovered by running `receive` again without a file, or by `commit`; only the
recorded staged tree or its exact direct-child commit is accepted. `discard` only
restores an unchanged, uncommitted pending receipt. No package instructions are
executed, but repository checks and Git hooks do execute your own repository code:
only accept trusted patches.

One pending receipt is kept in `.laoban/state/delivery.json`. Do not
manually edit the receipt. If an operation was interrupted and a lock remains,
check that no process is active and inspect the index and HEAD before manually
removing the stale `.laoban/state/delivery.lock` directory. A crash before receipt creation
may leave staged changes which need manual inspection. There is no automatic
rollback of arbitrary human edits.

### Local state and upgrade

| Path under `.laoban/state/` | Contents |
| --- | --- |
| `threads.json` | Task identity, title, lifecycle and latest delivery references |
| `patch-ids.json` | Durable patch-number counter (or legacy map before existing event migration) |
| `delivery.json` | Pending recovery receipt, present only during an incomplete integration |
| `delivery.lock/` | Transient integration lock, held across the same transaction as before |

Laoban creates a local ignore file so existing projects do not need a tracked
configuration change. Project ZIP selection excludes the state directory even
if an explicit keep rule matches it. Neither retained nor full clean removes
the durable state. Each Git worktree has its own state directory, with the same
worktree-local scope as the old records.

Laoban does not read, migrate or write application state in Git's administrative
directory. Temporary private merge indexes also live under `.laoban/state/`
and are removed after use. Git operation markers and tags remain Git-owned.

### Verification is session evidence

The existing delivery-progress event records the completed check outcome,
actual check completion timestamp (injected clock), revision stability and
worker revision before preparing any handover or finalising the delivery.
A timed-out delivery with a recorded terminal check therefore retains that
check; an unfinished check without terminal evidence is not a pass or failure.
Local checks require a clean, stable revision; worker checks use their pinned
returned revision. A shared check is attributed only to its actual owner.

The planner derives current and outstanding verification from session facts;
thread and inbox views consume that projection. Task lifecycle operations need
only task identity and lifecycle. The registry's old `check` field is ignored
on read and omitted on subsequent writes, and both old Git-directory and
relocated per-revision check summary files are ignored. They
were not independent evidence and cannot prove a verification after its
session disappears. If cleanup deletes the relevant sessions, the answer is
unverified until a new check supplies evidence. Task identities, latest
delivery names, numbering and recovery receipts survive cleanup.

## Package contract (version 1)

A ZIP contains exactly three ordinary root members:

| File | Purpose |
| --- | --- |
| `change.yaml` | Identity, revision and attempt |
| `change.patch` | Git-compatible binary-capable patch, relative to repo root |
| `commit.txt` | Commit subject and explanatory body, plain UTF-8 data, no commands or reserved trailers |

```yaml
version: 1
project: '@example/project'
baseRevision: 0123456789abcdef0123456789abcdef01234567
thread:
  id: simplify-validation
  title: Simplify validation
change:
  id: consolidate-schema-checks
  attempt: 1
supersedes: # optional, all attempts of these logical changes
  - schema/redundant-validation
  - validation/old-check
```

Use the actual full Git SHA from `.laoban/review.json` in a review ZIP. For older
archives without a recorded revision, state `baseRevision: null` and include a
non-empty `baseSnapshot` describing the source. Do not invent a SHA. If the review
metadata reports dirty files, the ZIP may include uncommitted changes; identify
that limitation. A rebase retains the thread and change IDs and increments attempt.
Thread and change IDs use lowercase letters, digits and internal hyphens.
Optional `supersedes` lists unique exact `thread/change` IDs, not filenames,
commit messages or attempt numbers. It cannot refer to this delivery's own
logical change. Preserve the list on rebase. When incorporating an uncommitted
replacement, explicitly include any earlier changes it would have superseded;
uncommitted declarations are not history.
`Development-Thread`, `Change-Id`, `Change-Attempt`, `Supersedes`, `Resolves`,
`Patch-Number` and `Delivery-Zip` trailers are supplied by Laoban. The last two
record the assigned patch number and received ZIP basename for navigation in
Git history, even after local sessions or ZIPs are removed. Older commits and
pending receipts may lack these fields.

The package is deliberately not a shell script, task tracker or remote service.
The CLI is the local integration and verification boundary; running receive authorises integration; verification follows the commit.

## Compact failure reports

On a failed verification, the normal check writes a compact Markdown report containing the delivery filename, thread/change identity when available, integrated commit, check session and failure evidence. Its path is printed and retained in the existing delivery session for `patch status`. Upload this report first; the existing handover ZIP remains available if the AI needs source or full logs. Use `task resolve` to prepare a concise clipboard prompt from this evidence.

## Close the resolution feedback loop

The clipboard prompt from `task resolve` includes an exact `resolves` block
to copy into the returned delivery's `change.yaml` (number, original failure
session, logical key). A rebase can refer to an earlier attempt of the same
change; a fix forward uses a new change ID. Keep references on rebase. Multiple
references can identify multiple failures. The reserved `Resolves` Git trailer
records the declaration for audit, and the normal session records its outcome.

The default `patch status` is a compact action list. **Needs resolution**
means a failure needs a handover; **Resolution requested** means the clipboard
was prepared (not necessarily sent); **Resolution received** means a linked
response is present and awaiting integration. In-progress responses appear
under **In progress**. Once a response fails, its own number is actionable.
A response is shown once with the failure number(s) it addresses.
Use `patch status --full` or `task status --full` for exact session history and
resolution links; `--json` includes both raw evidence and grouped actions.

`laoban task ignore 66` records that you accept the outstanding failure and
do not intend to address that exact session. It disappears from the action
list, remains in history, and does not turn a failed check into a pass.
A new failed attempt or check is a new decision, even with the same patch
number. Ignoring a failure changes only session evidence, not source or Git.
Use `laoban task ignore 44,15,53` to accept several failures; all selectors
are validated before recording individual ignore sessions.

`laoban task resolve` is the everyday entry point. A linked correction for
a current failed scope takes priority over an older pending verification or
another investigation. Its actual admission blocker or in-progress state
remains visible. Without a correction, investigate or inspect the current
failed scope when a candidate is available. A known outstanding rebase is
actionable before generic inspection of an unattributed check. Then consider
other handovers, verification and ordinary new deliveries. Order within a handover priority is preserved.
Explicit selectors still permit deliberate replay. On a failed HEAD,
`patch status` and `task status` highlight the same next action; the JSON
`recommendedAction` is also available from `patch plan`. Guidance does not
create an investigation receipt or copy unrelated evidence to the clipboard.

**Present** means the proposed patch would make no change, but delivery
metadata does not establish integration. Run `laoban task resolve` for
the next action. Use `laoban task ignore <number>` to accept that attempt;
when no number has yet been allocated, use the displayed
`thread/change@attempt` selector. Acceptance records the manifest, filename
and patch number in a completed task-ignore session. It is not an integration,
verification, or correction receipt. Intake skips that attempt and obsolete
earlier attempts, even if the ZIP has been removed and later downloaded again.
A newer attempt remains eligible. The full status and delivery history retain
the acceptance; the project HEAD and verification state are unchanged.


**Recently recovered** preserves the failed patch and identifies the verified
response (`resolved by #69`) or the first available later passing check of a
reachable revision (`green at #69` or a standalone check session). A descendant
pass is evidence of recovery, not attribution of the cause to a particular patch.
A failed direct check with no recorded module-impact lead may be routed to its
exact delivery owner for investigation, unless recorded impact excludes it.
This is a destination, not causal evidence; shared and standalone checks do
not acquire a delivery owner by guessing.
A successfully rebased attempt is identified separately. Recent recoveries are
ordered by the completion time of their recovery evidence when available. Full and JSON output
retain the failure and verification session identities.

`patch status --last 20` keeps the attention view and increases each recent
outcome section to at most 20 entries. Outstanding work is never truncated by
this option. `patch status --all --last 20` selects the raw session history;
`--failed` likewise selects historical failed sessions.
An incomplete session beyond the configured history timeout is shown as
`timed-out` in delivery history, not as a failed check or ongoing receive.
Any recorded integration remains unverified until real check evidence arrives.
The timeout does not clear an interrupted delivery receipt or bypass Git
transaction safety.

Only a reachable integrated
revision with definitive positive check evidence is marked verified; the
original failure is then removed from outstanding attention. Unknown/stale
references are displayed as unmatched, never used to close an item. A response
can fail without erasing the original failure. History depends on retained
sessions, not a separate task tracker. A verified response is evidence of a
passing check, not a guarantee of semantic correctness.

## Test organisation

Keep each independent Git/filesystem integration scenario in its own
`.test.ts` file, grouped by capability under `test/`. The root test files
group fast unit tests and retain the two standalone integration scenarios.
Shared fixture operations belong in `test-support/`, not in discovered test
files. This lets Node schedule scenarios independently without changing
their assertions or introducing a custom runner.

Run the package's full suite with an explicit native concurrency override:

```powershell
pnpm --filter @laoban/command-patch test --test-concurrency=8
```

Compare runs at different concurrency levels on the same machine and revision.
The ordinary Laoban workflow still takes its native concurrency from the
machine-local runtime configuration.

## Experimental evidence-driven resolution plan

After receiving the shared impact service and session impact evidence increments,
inspect the new planner alongside the existing workflow:

```powershell
laoban patch plan
laoban patch plan --json
```

This is read-only. It does not start a session, acquire the integration lock,
run checks, request a rebase or commission an investigation. The JSON output
includes the normalised session evidence as well as the recommended actions.

Integration and admission are independent read-only projections of the ordered
task history. Integration requires a valid recorded revision and explicitly
successful patch application; admission also describes rebase and ignored-present
outcomes. Legacy manifestless integrations retain their recorded identity and
impact where available, without inventing a manifest or an admission.

Verification projects only the owning session’s evidence. Ordered outcome
rules distinguish pinned pass/fail, inconclusive results and unfinished
checks; an explicit coverage observation takes precedence over recorded
receipt scope. Active standalone observations and unfinished integrations
retain their existing replacement and fallback order. Investigation receipts
are projected independently without inferring proof of a correction.

A candidate is a lead, not proof of causation. The planner compares observations
on reachable revisions, uses recorded impact where available and widens the
candidate set when history, dependency graphs or coverage are uncertain.
Older sessions and worker reports may lack comparable failure identities or
coverage information. Missing evidence is not a pass. Reverts are ordinary
commits and previous observations remain historical evidence.

Continue to use the existing receive, status and resolve commands. Default
status uses the planner for verification and rebase attention while retaining
its resolution-request, response and recovery tables. New checks retain their
own status observations in the session result (including nested checks);
legacy sessions still read the existing observation journal when necessary.
A single revision graph and commit history snapshot is reused for status,
ancestry and inbox history lookup. Status never writes or backfills evidence.
The diagnostic plan remains available for inspecting the underlying evidence.

An integrated delivery with an exact resolution reference answers the old
investigation without proving it fixed. The planner tracks that response
until a check of its revision or a descendant covers the original failure.
A failed project check can supply positive evidence for a module that
actually passed; missing or blocked observations cannot. An explicit
`task resolve <number>` of an answered failure reports the correction and
its verification state without creating another clipboard request. A later
observation of the same failure remains independently actionable. The
original check and all response references remain in session history.

Use `laoban patch plan --full` for per-failure attribution details. The normal
output groups observations that lack sufficient evidence, instead of proposing
an investigation for each historical unknown. A failed current check with no
attributable cause needs inspection, not another speculative resolution.

To receive without waiting for verification:

```powershell
laoban patch receive --defer-check
laoban check --all --build
```

Deferred receive uses the ordinary admission transaction, thread bookkeeping
and revision-specific impact capture, but does not launch local or worker checks.
It retains committed deliveries as unverified. Rebase handovers and recovery
rules are unchanged. Use an ordinary full check when ready; a clean full pass
at a descendant is evidence for the integrated batch, not individual blame.

The experimental plan groups integrated deliveries awaiting a completed check
by development task. It uses the recorded task title, not the change ID as the
title. The default lists at most ten of these deliveries; `--full` shows all.

An explicit `laoban task ignore` accepts the exact outstanding delivery
session, key and number. It removes that rebase from attention without marking
it verified or deleting evidence. A newer failed attempt still needs attention.
Likewise a subsequent check can produce fresh failure evidence; a no-change
investigation is not an ignore. Pending indicates that no completed result
has been recorded, not that a process is necessarily running.

### Scoped investigations

A failed shared check is one observation, not a separate diagnosis for every
delivery it included. When the planner has enough evidence, `task resolve`
selects the conversation of a candidate delivery and commissions the union of
its still-unrequested candidate deliveries for the same check session and
checked revision. One clipboard handover and session cover the group, retaining
each delivery's own failure identities and exact reference. An explicit patch
selector can regenerate the group's handover. Rebases, unscoped failures and
different check observations retain separate handovers; task titles are not
used as identities.
The handover includes the checked revision, comparable passing revision(s),
other failures from the observation and intervening authored commit messages
from the recorded Git history. The full failure report is context, not a
request to repair every failure in it. If attribution is unknown, inspect the
check report rather than assigning the entire batch to its latest delivery.

An integrated correction answers only the failure identities recorded in its
request; it does not retire unrelated failures from that check. Verify the
affected scope to establish recovery. Legacy single-delivery references to one symptom remain compatible; an
unscoped shared check or multi-symptom reference cannot establish a scoped
correction. If several requests for the same reference specify different
scopes, the existing reference alone is ambiguous; keep the failures open until
verification establishes the result.

If a commissioned investigation finds no defect attributable to the delivery,
record the reason against the exact request session printed in its handover.
For a grouped handover this means that no change is warranted for the entire
commissioned scope, not just one candidate:

```powershell
laoban task no-change 2026-12-27-031-task-resolve --reason "Reviewed the changed paths; failure is outside their impact"
```

This writes an ordinary investigation session, linked to the copied request,
failure identities and inspected source revision. No source archive, check,
ignore or delivery is created. The failure remains in the plan until actual
verification or another explicit action resolves it. A no-change receipt does
not automatically commission the same investigation again. Automatic resolution
advances to the next eligible candidate; if none remains, it reports completed
investigations and outstanding evidence. A different check or expanded failure
scope is eligible again. An explicit patch selector can deliberately replay
a completed investigation.

### Comparable verification evidence

A check contract produces an observation for a scope at a revision. The
execution plan obtains the observation; it is not the contract.

Module report identity (v2) includes the logical call site, module, report
location and extraction definition, not rendered commands, selected siblings,
partitions, workers or archive destinations. The rendered producer command is
retained separately in the session observation for diagnosis. If the purpose of
a check changes, change its declared check or report contract: the identity does
not infer shell command semantics.

A clean scoped check provides evidence for the modules it actually observed,
without becoming a whole-project pass. A different v2 contract, missing report
or blocked prerequisite is not proof. Command-only results and workspace-wide
reports retain exact execution-scope matching (v1), because they do not provide
independent module proof.

Older observations without a definition retain legacy whole-project recovery.
For old v1 module reports, a genuine pass for the same check, module and report
location can prove recovery across different rendered commands; a differing
failing report cannot. The legacy digest cannot reveal its old extraction
contract. Historic failure IDs and receipts remain unchanged.

### Module-impact attribution

The planner consumes normalised integration and verification facts, not a Git
or filesystem service. Each integration's recorded affected modules already
use both of its own historical graphs at acquisition time. Only the impact
result is recorded in a version 2 receipt, not the graph objects. Legacy
receipts are validated for both original graph shapes before normalising to
the compact form; incomplete evidence remains unknown. Graph mutations in another delivery
do not invalidate that evidence. Missing impact only makes that delivery
uncertain; a workspace-wide validation scope is not proof of a dependency
on each module (a directly changed module is still a lead).

For a stable module failure, known impact leads can be investigated, while
missing and project-wide evidence remains visible as uncertain. Deliveries
outside the recorded module impact are excluded from the leads, not declared
innocent of every possible fault. Missing green/compatible scope passes, incomplete
ancestry and unrecorded changes lower confidence independently and never
manufacture a candidate. Only changes at or before the first observation
can be leads for its introduction. No-change and prepared handovers remain
evidence: automatic resolution advances to other known leads rather than
requesting every uncertain delivery. Legacy direct failures without usable
impact retain their existing inspection and resolution behaviour.

A recorded whole-project green bounds attribution even if its verification
definition differs. It is not proof of recovery of a differently defined
failure. If the same symptom recurs after green, investigate the new interval
rather than the historical one. A newer compatible scope pass can narrow it
further. When no such observation exists, the boundary is unknown.

The normal plan displays the failed module, baseline, first failed revision,
impact counts and the conversation queue with exact resolution commands.
Investigation order follows receipt order (oldest first), never patch number.
Each conversation's earliest unrequested candidate anchors its grouped
handover for that check. This is an investigation order, not a likelihood
score. Automatic task resolution uses that same order; explicit selectors
and legacy rebase selection retain their existing behaviour.

Use `patch plan --full` to see the leads, uncertain deliveries, excluded
deliveries and evidence gaps. A lead is not established root cause.

### Planner rules

The planner binds pure, representation-independent rules to session facts:

- A later observation with positive evidence of a symptom's absence recovers
  that symptom. Missing, incomparable and blocked observations cannot.
- First occurrences and latest observations are selected by revision ancestry
  and completion order, not by input order or patch number.
- Attribution considers only revisions on the failure's ancestry, outside
  the common known-good boundary. Impact is affected, excluded or uncertain;
  missing impact is never exclusion.
- An integrated correction retires the investigation of the original and
  inherited pre-response observations, not the underlying failure evidence.

`planner/rules.ts` expresses recovery, observation ordering and attribution
through small typeclass contracts; `failures.ts` and `module-attribution.ts`
bind the existing evidence interpretation to these rules.

### Domains and ownership of results

We model the patch lifecycle as a graph of distinct problems, not a stack of
mandatory architectural layers. Each domain has its own vocabulary, rules and
meaningful results. The result of solving one problem becomes evidence for
another. Keep these results rather than discarding and reconstructing them.

The intended ownership is:

| Domain | Question | Owned results |
| --- | --- | --- |
| Delivery and historical evidence | What actually happened? | Delivery identities, attempts, integrated revisions, receipt and check facts, available inbox packages. |
| Impact analysis | What might a change affect? | Changed and affected modules in the context of that revision's graph; explicit uncertainty. |
| Verification | What has been demonstrated at a revision? | Comparable observations, known-good boundaries, outstanding failure identities and recovery evidence. |
| Attribution | Which deliveries could explain an outstanding failure? | Candidate deliveries, exclusions, uncertain impact and attribution boundary. |
| Investigation | What work has been requested or completed? | Matched investigation receipts, request state, no-change and ignore evidence. |
| Corrective delivery assessment | What was answered, and is there proof of recovery? | Exact correction associations, pending corrections and qualifying verification proof. |
| Resolution planning | What should the developer do? | Ordered investigation groups, delivery attention and recommended actions. |
| Presentation | How do we communicate those results? | Labels, tables, command text and JSON projections. |

The dependencies are a graph, not a prescribed sequence of modules:

```mermaid
flowchart TD
    E[Historical evidence] --> V[Verification]
    E --> M[Impact evidence]
    E --> I[Investigation]
    E --> C[Correction assessment]
    V --> A[Attribution]
    M --> A
    E --> A
    V --> C
    I --> C
    A --> R[Resolution planning]
    V --> R
    I --> R
    C --> R
    E --> R
    R --> D[Display]
    R --> X[Execution]
```

For example, a shared check fails test A after deliveries #210 and #211.
Verification establishes that A is outstanding; attribution identifies both
deliveries as leads. Investigation finds a completed no-change receipt for
#210 and no request for #211. Resolution planning recommends investigating
#211. Display renders `task resolve 211`; execution prepares that handover.
The no-change receipt does not clear A, and neither display nor execution
decides again which delivery to investigate.

#### Design rules

- Give each semantic result one owner. Reuse its result within an evaluation,
  rather than repeating the calculation or converting it into strings and
  parsing those strings back into decisions.
- Separate identification (matching facts to their identities and scopes)
  from decisions (applying rules to the identified facts).
- Acquire Git, session and inbox evidence outside pure rules. Missing evidence
  remains explicit; a read-only diagnostic may have less evidence than a live
  command. Equivalent supplied facts should produce equivalent decisions.
- Retain meaningful intermediate results for independent tests and consumers.
  Use existing typeclasses and partially applied pure functions where they
  separate rules from representation. This does not require a new service,
  persisted schema, cache or module per domain.
- Distinguish verification, correction and investigation states: an integrated
  response or completed investigation is not itself proof of recovery.
- Choose and order actions as structured domain results. Renderers may choose
  which details to show, but should not infer recovery, match receipts, choose
  investigations or interpret formatted labels as business data.

In the current implementation, `correction-evidence.ts`,
`investigation-evidence.ts` and `attention-identification.ts` identify facts;
`correction-rules.ts` and `investigation-rules.ts` derive proof and request
state. `investigation-order.ts` and `attention-selection.ts` share ordering
rules. The planner owns the scoped investigation queue. The operational
decision joins it to the identified attention rows and incoming replies,
and appends compatible legacy handovers. Prefer removing redundant calculations and preserving
existing behaviour over adding a new abstraction just to fit the diagram.

A no-change receipt completes only its investigation, not the failure.
An integrated answer awaits compatible proof of recovery. A newer response
to the same target bounds the earlier answer's verification window, even when
the newer response's scope is ambiguous. An expanded scope needs a new
request if no existing receipt covers it in full. The plan carries its
derived queue; status and resolve consume the same operational decision
(including legacy actions). No session or delivery format
changes are needed.

Tests exercise the rules with alternate representations without Git or
filesystem access, and compare planner, status and resolve decisions.

Attention now retains the investigation assessment (including its matched
receipts) and the selected correction assessment, rather than flattening
them into receipt flags and patch numbers for other consumers to interpret.
The planner calculates pending corrections once. Link correlation uses the
planner's proof when available and retains the legacy verification fallback
for unresolved legacy references. Status and resolve consume the identified
results; legacy status JSON fields are projected only at the output boundary.


Stage 4: the pure operational decision retains the planner's exact scoped
members, matches them to the current attention rows, removes members with
received answers and appends legacy/rebase actions. The first surviving
delivery determines a conversation's queue position. No new scoped target
can be invented by the live projection. Missing or inconsistent scope
evidence remains visible for inspection. Explicit resolve selectors can
still replay a prior handover.

`patch plan` now reads the same read-only attention snapshot as status and
resolve, so inbox replies and legacy actions are included. Its JSON
`resolutionQueue` is the ordered actionable handover list, also available
in `patch status --json` and default `task status --json`. The plan's
`investigationQueue` contains the scoped subset; neither queue includes
non-handover guidance. The separate `recommendedAction` contains the next
operational action, which may be to receive an answer rather than commission
another investigation. Failure attribution and historical evidence remain
unchanged. Legacy direct delivery failures may
still have a handover despite missing attribution evidence; the diagnostic
retains that warning and shows the same command as status.

The presentation boundary is explicit:

- `attention-outcomes.ts` owns the attention groups and typed action choices.
  It consumes the retained resolution decision, including its shared handover
  numbers; it does not infer candidates or match receipts again.
- `status-model.ts` selects recent outcomes, task and thread rows; the existing
  recovery acquisition is invoked separately by the command.
  `task-overview-model.ts` selects each task's result, actions and ordering
  using structured outcomes, never the text of a command or status label.
- `planner/plan-outcomes.ts` selects the diagnostic summary and next advice
  from the same resolution decision.
- `status-presentation.ts` orchestrates the read-only commands. The renderers
  (`status-render.ts`, `task-overview.ts`, `attention-actions.ts`,
  and `planner/format-plan.ts`) translate decisions into the existing
  console and JSON representations. Column widths, verbosity, labels and
  command spelling belong here; receipt matching, recovery and action
  selection do not.

Compact and detailed output deliberately retain their existing different
  visibility rules. No rendered command or status string is an input to
  another decision. Changing presentation text cannot change the
  resolution queue or task priority.


#### Retained verification and investigation results

The verification domain assesses each snapshot once. It retains the normalized
failure occurrences, positive absence evidence indexed by exact report scope
and observation, outstanding and recovered occurrences with their qualifying
proofs, whether a later full green bounds each outstanding occurrence, latest definitive
verification by revision, and revisions covered by those whole-project passes.
The indexes refer to acquired facts, not copies of reports or persisted
calculations. A subsequent whole-project pass can bound diagnosis without
proving recovery under a changed check definition. Once corrections and the
last green have identified the remaining first occurrences, verification
retains maximal prior-pass bounds for those origins only. Inherited failures
do not need their own diagnostic interval.

The same failure key is used for absence proof, attribution, correction scope,
investigation receipts and operational rows. A report scope is part of the
identity, even when two reports name the same test file. Historical receipt
IDs are interpreted against all the original observation's failures (including
recovered ones). An unambiguous alias maps to its exact current key; an
ambiguous or missing alias cannot establish a scoped request or correction.
Session records are never rewritten.

Correction rules consume the retained absence evidence, then apply their own
response revision and replacement-window rules. Attribution consumes the
retained diagnostic bounds; delivery verification and pending-state selection
use the same latest-revision result. Modern recovery history consumes the
retained common proof for the reported scope, even when another module failed
in that check. It labels a non-whole-project proof as scope recovery, not green
HEAD. A check with no common proof is not given a single recovery provenance.
Legacy evidence without a comparable definition keeps its existing ancestry
fallback. Diagnostic JSON continues to show compact outstanding/recovered
occurrences and their proof identities; the other indexes are snapshot-local.
No session or delivery format changes are needed.

The investigation domain identifies each exact observation and complete
candidate scope once (target session, delivery key/number, checked revision
and symptom IDs). It retains the assessment and matched receipt identities,
including an unconfirmed clipboard attempt. The planner queues the
unrequested assessments; check attention projects the same candidate scopes
and attaches the same assessment by value identity. Legacy rows without a
planner scope use the existing receipt rules. No session data is rewritten.

A conversation group is identified by thread, failed-check session and
checked revision. Each member has its exact observation and delivery identity
including symptom scope. Operational handovers are indexed by those values,
not by JavaScript object references. The group survives a copied row or a
partial response; the first remaining member supplies the handover number.
The JSON resolution queue exposes the same structured group identity.

`attention-view.ts` coordinates one snapshot: `attention-evidence.ts`
acquires the facts and their planner results, `attention-rows.ts` projects
delivery/admission and verification rows (with explicit legacy fallbacks),
then identification attaches retained assessments and the resolution
decision is made once. Presentation consumes the results; execution uses the
same decision. This is a decomposition of the existing workflow, not an
additional persistent store or a new service.

When `task resolve` cannot proceed, it explains the blocker and gives the next action.
For a dirty workspace it lists changed paths (bounded), directs you to `git status --short` and
explains how to preserve local work before retrying. It does not discard, stash, or commit
your changes. Present deliveries require explicit confirmation before acceptance; a matching
commit subject alone is not proof. Unfinished checks are not assumed to be running.

When a shared local check fails without reliable attribution, `task resolve` may prepare
an investigation for a recorded batch member (after attributed work), and an exact patch
number can deliberately select that member. The handover identifies the actual checked
revision and session and does not claim that the selected delivery caused the failure.
A standalone unattributed check still requires inspection; no task is invented.

### One named delivery assessment

`delivery/assessment.ts` evaluates a receipt using an ordered named chain:
admission rejection, invalid verification evidence, actual terminal result,
then unfinished or expired progress. The first matching rule wins.
In particular, a worker reporting the wrong revision is inconclusive, not
verified or failed. Local proof requires an explicitly stationary revision
and either a recorded completion timestamp or a clean matching end snapshot.
An old receipt with no pin is not definitive proof.

The operational snapshot retains a map keyed by session. Task history,
verification facts, inbox and live attention rows consume that same
assessment (including the rule name); the planner's JSON evidence exposes
the winning rule. The assessment is derived, not a new persistent record.
Standalone checks and existing decision chains retain their own rules.

## Release history

The read-only `release history`, `release show <version>`, `release changes
[--since <version>]` and `release patch <number>` commands reuse Git delivery
trailers and exact-revision ancestry. They do not depend on the inbox,
a Laoban project manifest or a new database. Retained receive/commit session
records can enrich missing provenance using the exact integrated revision of
a Git delivery, including failed checks after integration, and explicitly
migrated numbers. Only recorded values are considered; the task-number
allocation fallback is never used. Git trailers take precedence; the
optional `sessionProvenance` object indicates recovered fields and source
session IDs, while `delivery` continues to describe the commit trailers.
When observations disagree about a missing field it stays unknown.
`sessionEvidence` indicates whether session acquisition was available, not
whether the retained history is complete. Missing/pruned sessions do not
remove Git commits or prevent inspection and the command neither creates
nor updates session snapshots. All commands support
`--json` and the existing global `--clip`. `release changes --prompt --clip`
provides every full commit description to an AI, even if there are no delivery
trailers. This is drafting evidence only; use `release notes prepare` to
request a downloadable Laoban delivery ZIP. A shallow clone or missing local
tags can limit historical evidence.
The release model and acquisition port are exported independently of CLI
rendering for future UI and documentation consumers.


### Release-note preparation

`release notes prepare [--version <version>] [--since <version>] [--json]`
uses the same comparison model as `release changes`; the planned version is
separate from actual tagged releases. The prompt includes all commit evidence
and explicitly requires a download link to the actual
`laoban-release-notes-<version>.zip` delivery (not inline Markdown, a code
block or a standalone Markdown file). The ZIP contains the three standard
delivery members and creates or updates only `docs/releases/<version>.md`
as UTF-8 Markdown with LF line endings, including review uncertainties
in the notes. The existing review archive and configured task
handover provide the source, genuine revision, project and `releases` thread
identity. The prompt is copied automatically (manual fallback on failure);
stdout gives developer instructions to attach the archive, review the AI
delivery and use `patch receive`. JSON mode returns evidence only, without an
archive or automatic clipboard. The version defaults to the authored version
file. No AI service is called; nothing is committed, tagged or published by
preparation.
