# @laoban/node-git

The Node Git acquisition adapter supplies repository root lookup, make change sets and session Git snapshots. The existing Git invocations, options, baseline and failure behaviour are unchanged. The CLI injects root lookup into ZIP and change/snapshot acquisition into script execution. Snapshot shape, validation and formatting remain in @laoban/module-discovery.

`pnpm --filter @laoban/node-git test` exercises real repositories.

Delivery integration first uses ordinary Git applicability and then Git's
three-way merge in a private index. If Git reports conflicts, two conservative
structural rules may resolve them:

- Independent, uniquely named `node:test` calls appended to an otherwise
  byte-identical test file. Existing tests run in their original order, followed
  by the incoming additions.
- Exact incorporated additions to a named TypeScript interface: all existing
  property signatures must be preserved verbatim, and one side must include
  every optional property added by the other, in order.

The TypeScript parser is loaded only for eligible conflicts; delivery code is
never executed by these rules. Any unrecognised region, ambiguous path, conflicting mode
change, duplicate name or unsuccessful remaining Git apply leaves the delivery
unresolved. Only when every conflict is recognised does the adapter reapply
the remaining sections from HEAD in the private index and stage the proven
resolution blobs. The usual live-tree delta validation and commit-before-check
workflow are unchanged. It does not globally prefer either side or apply
Git's union merge driver to arbitrary files.

Patch commands acquire the repository root and its worktree administrative
directory together. The invocation passes that location for Git operation
markers. The separate local delivery-state access stores records and locks
exclusively under `.laoban/state/`, independent of Git directory resolution.
Private merge indexes and temporary conflict files also live there and are
removed after use. Legacy application files in Git administrative directories
are ignored, not migrated. Obsolete per-revision check summaries are ignored; verification is derived from retained sessions.
Commit information includes the exact tree and ordered parents with the
message, avoiding a second process after committing a delivery.

Historical impact acquisition uses one scoped, unbuffered `git cat-file --batch`
subprocess per revision. The existing tree listing and project discovery still
determine which files are read. Requests use exact blob IDs, responses are
byte-framed and bounded, and the reader is closed when discovery finishes,
including on error. No blob contents or reader processes are cached between
reads or acquisitions. Standalone revision file access remains available.
