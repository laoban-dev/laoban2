# @laoban/node-init

Local implementations of the existing init source, destination and initialisation services. Owns live demo acquisition, packaged demo catalogue, filesystem install and nuke. The policy and validated plans stay in @laoban/init. Build packages the reproducible catalogue in dist/demos; the compiled CLI reads it from this adapter.

`pnpm --filter @laoban/node-init test` exercises the filesystem, packaging and preflight guarantees.

The root `.laoban/AI_DELIVERY.md` is the sole authored guide. Built-in live demos and the packaging tool add it through the same directory source; custom demo catalogues retain their own resources. Do not copy the guide into demo source directories.
