# @laoban/node-git

The Node Git acquisition adapter supplies repository root lookup, make change sets and session Git snapshots. The existing Git invocations, options, baseline and failure behaviour are unchanged. The CLI injects root lookup into ZIP and change/snapshot acquisition into script execution. Snapshot shape, validation and formatting remain in @laoban/module-discovery.

`pnpm --filter @laoban/node-git test` exercises real repositories.
