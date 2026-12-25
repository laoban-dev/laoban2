# @laoban/node-init

Local implementations of the existing init source, destination and initialisation services. Owns live demo acquisition, packaged demo catalogue, filesystem install and nuke. The policy and validated plans stay in @laoban/init. Build packages the reproducible catalogue in dist/demos; the compiled CLI reads it from this adapter.

`pnpm --filter @laoban/node-init test` exercises the filesystem, packaging and preflight guarantees.
