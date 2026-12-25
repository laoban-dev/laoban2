# Cross-command integration tests

Private, non-published workspace package. Owns end-to-end script/history/cleanup workflows including inherited sessions, reports, metrics, profiling and publication verification. No production package depends on it.

Run its tests with:

```sh
pnpm --filter @laoban/command-workflows test
```
