# AI change delivery

A development thread is continuing work on a subject, not a Git branch. Deliveries
are integrated into the current checked-out branch after verification. Local
lightweight tags under `laoban/thread/` identify the last successfully delivered
commit of each thread. They are mutable, not release tags; Laoban does not push them.

## Receive a delivery

In machine-local `.laoban/config.yaml` (not committed):

```yaml
patches:
  directory: C:/Users/you/Downloads # default: home directory / Downloads
  gitHistoryDepth: 10              # recent commits inspected first
  scanLimit: 20                    # newest patch-named ZIPs inspected
```

Automatic discovery considers ordinary ZIP files with `patch` in their filename
(case-insensitive), newest modification time first, up to `scanLimit`. The ZIP
central directory is inspected for a root `change.yaml` without extracting
contents. Unrelated archives are ignored, and recognised malformed deliveries
are diagnosed. Status hides committed, superseded and other-project deliveries
by default; `--all` includes them within the same scan window. Explicit `--file`
bypasses the naming and scan-window filter. Name new deliveries `something-patch.zip`.

Relative directory settings are resolved against the repository root. The project
identity is the explicit `name` in the root `.laoban/laoban.yaml`.

```powershell
laoban patch status
laoban patch status --json
laoban patch status --all
laoban patch receive
laoban patch receive --file C:/Users/you/Downloads/my-change-patch.zip
laoban patch verify
laoban patch commit
laoban patch threads
laoban patch thread my-thread
```

`status` is read-only with respect to the working tree and index. It distinguishes
applicable, conflicting, integrated, apparently present, pending, superseded,
wrong-project and invalid packages. It looks for delivery trailers in recent
history first, then searches older reachable commits by change ID. An ordinary
review ZIP is not a delivery. With multiple eligible deliveries, select explicitly.

`receive` requires a clean working tree and index, and an ordinary checked-out
branch with no Git operation underway. It checks applicability against current
HEAD (even if the stated base revision has moved), stages only the patch and runs
the project's configured `check` script across all modules. If the patch conflicts,
it leaves the tree alone and produces a fresh numbered review ZIP with the current
Git revision, suitable for a rebase request. A failed check leaves the patch staged
for inspection; nothing is committed. `verify` retries the check. `discard` restores
only an unchanged pending delivery after checking its staged tree and HEAD.

`commit` is explicit. It requires a successful verification receipt, the same HEAD,
exact staged tree and no extraneous working-tree changes. It uses Git and the
provided message, appending delivery identity trailers, then advances the thread
tag. If the commit succeeds but the tag update fails, retry `commit` to finish only
when HEAD is exactly that verified direct-child commit. `thread` reports commits
and the file diff summary between the last delivery and the current integration HEAD.
No branch changes, push, or executable instructions from a ZIP are performed.
The configured check and Git hooks run your own repository's code: only accept
changes from a trusted contributor, and review the patch before applying it.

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
The CLI is the local integration and verification boundary; the user decides when
to commit.
