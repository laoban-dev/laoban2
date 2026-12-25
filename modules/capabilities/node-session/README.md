# @laoban/node-session

Local implementations of SessionStore, InstanceLogStore, ObservationSource and ObservationStore. Session lifecycle and history interpretation remain in @laoban/session. The adapter supplies SessionLogPaths (including legacy names, SHA-256 and nested invocations), native session environment lookup and streaming UTF-8 text output. The on-disk format, allocation, append and projection algorithms are unchanged.

`pnpm --filter @laoban/node-session test` runs the moved storage integration tests.
