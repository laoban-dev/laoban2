# @laoban/node-session

Local implementations of SessionStore, InstanceLogStore, ObservationSource and ObservationStore. Session lifecycle and history interpretation remain in @laoban/session. The adapter supplies SessionLogPaths (including legacy names, SHA-256 and nested invocations), native session environment lookup and streaming UTF-8 text output. The on-disk format, allocation, append and projection algorithms are unchanged.

`pnpm --filter @laoban/node-session test` runs the moved storage integration tests.


## Disposable session history snapshot

`localSessionHistorySnapshotStore` implements the semantic snapshot storage
port using ordinary paths under `.laoban/cache`. It reads a JSON snapshot
and publishes a replacement via an exclusive temporary file and the injected
atomic rename adapter (including its Windows retry policy). Linked cache
directories and linked snapshot files are not used. A publisher does not
recreate a cache generation removed by clean. The session capability owns
validation, reconciliation and timeout policy; this adapter owns only storage.
Concurrent writers may publish in either order; the next reconciliation
discovers all current identities. No session evidence is modified.
