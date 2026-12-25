# AI change delivery

AI contributors should follow [the project delivery guide](../../../.laoban/AI_DELIVERY.md), shipped with every built-in init demo.

A development thread is continuing work on a subject, not a Git branch. Deliveries
are integrated into the current checked-out branch before quality verification. Local
lightweight tags under `laoban/thread/` identify the last successfully delivered
commit of each thread. They are mutable, not release tags; Laoban does not push them.

## Receive a delivery

In machine-local `.laoban/config.yaml` (not committed):

```yaml
patches:
  directory: C:/Users/you/Downloads # default: home directory / Downloads
  gitHistoryDepth: 10              # recent commits inspected first
  scanLimit: 20                    # newest ZIPs inspected
```

Automatic discovery considers ordinary ZIP files (case-insensitive extension),
newest modification time first, up to `scanLimit`. The ZIP
central directory is inspected for a root `change.yaml` without extracting
contents. Unrelated archives are ignored, and recognised malformed deliveries
are diagnosed. Status hides committed, superseded and other-project deliveries
by default; `--all` includes them within the same scan window. Explicit `--file`
bypasses the discovery scan window. A delivery is identified by its archive contents,
not its filename.

Relative directory settings are resolved against the repository root. The project
identity is the explicit `name` in the root `.laoban/laoban.yaml`.

```powershell
laoban patch status
laoban patch status --json
laoban patch status --all
laoban patch status --full
laoban patch receive
laoban patch receive --full
laoban patch receive --file C:/Users/you/Downloads/my-change-patch.zip
laoban patch verify
laoban patch threads
laoban patch thread my-thread
laoban patch thread start my-thread --title "My development thread"
laoban patch thread close my-thread
laoban patch thread reopen my-thread
```

`status` is read-only with respect to the working tree and index. It distinguishes
applicable, conflicting, integrated, apparently present, pending, superseded,
closed-thread, wrong-project and invalid packages. It searches recent Git history
first, then older reachable commits by change ID. For a conflicting delivery
without trailers, the recent history window is also searched for a stable Git
patch ID or matching commit subject. A matching patch ID is shown as already
applied; a matching subject alone is shown as likely already applied, not proof.
Neither is automatically rebased. A clean applicable patch is never suppressed
solely by a subject match. The default text displays filename and commit subject
first; `--full` adds manifest, path and applicability details. An ordinary review ZIP is not
a delivery. `receive` chooses the newest eligible delivery, ignoring superseded
attempts; `--file` selects a specific one. Different payloads claiming the same
change and attempt require explicit selection.

`receive` requires a clean working tree and index, a checked-out branch and no
Git operation underway. It validates the package, checks Git applicability against
current HEAD, stages only the patch and **commits it immediately**, adding delivery
trailers and updating the local thread tag. It then runs the project's configured
`check` script. A failed check returns a failure status but retains the commit and
thread tag: fix forward with a new change ID. The current thread's latest check
result is recorded against the committed SHA; the normal check session preserves
its own execution evidence. `verify` retries the check on the delivered HEAD.

If applicability fails, receive leaves the tree unchanged and generates a revision-
identified review ZIP and copyable rebase request with the thread, change identity,
next attempt and archive path; `--full` includes the previous base, Git SHA and actual Git errors. The rebased delivery retains
its change ID and increases the attempt; a fix to committed software is a new change.

`threads` shows known active/closed threads, their last delivered revision and
verification outcome. `thread start` opens a named thread before any delivery;
`thread close` prevents new receipts, and `thread reopen` makes it eligible again.
An unknown thread is announced and registered upon successful commit. Existing
thread tags are recognised as active until explicitly closed. Thread state and
check outcomes live in repository-local Git metadata; tags remain lightweight,
mutable local markers. `thread <id>` shows commits and the file diff summary since
that thread's last delivery. No branches or pushes are created.

`commit` is a recovery command, not a normal step. An interrupted delivery can be
recovered by running `receive` again without a file, or by `commit`; only the
recorded staged tree or its exact direct-child commit is accepted. `discard` only
restores an unchanged, uncommitted pending receipt. No package instructions are
executed, but repository checks and Git hooks do execute your own repository code:
only accept trusted patches.

One pending receipt is kept in Git's local metadata, not the working tree. Do not
manually edit the receipt. If an operation was interrupted and a lock remains,
check that no process is active and inspect the index and HEAD before manually
removing the stale `laoban-delivery.lock` directory. A crash before receipt creation
may leave staged changes which need manual inspection. There is no automatic
rollback of arbitrary human edits.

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
```

Use the actual full Git SHA from `.laoban/review.json` in a review ZIP. For older
archives without a recorded revision, state `baseRevision: null` and include a
non-empty `baseSnapshot` describing the source. Do not invent a SHA. If the review
metadata reports dirty files, the ZIP may include uncommitted changes; identify
that limitation. A rebase retains the thread and change IDs and increments attempt.
Thread and change IDs use lowercase letters, digits and internal hyphens.
`Development-Thread`, `Change-Id` and `Change-Attempt` trailers are supplied by Laoban.

The package is deliberately not a shell script, task tracker or remote service.
The CLI is the local integration and verification boundary; running receive authorises integration; verification follows the commit.
