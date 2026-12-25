# @laoban/node-session

Local implementations of SessionStore, InstanceLogStore, ObservationSource and ObservationStore. Session lifecycle, history interpretation and persisted naming remain in @laoban/session. The on-disk format, allocation, append and projection algorithms are unchanged.

`pnpm --filter @laoban/node-session test` runs the moved storage integration tests.
