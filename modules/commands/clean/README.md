# Cleanup commands

Owns `clean` and `admin clean-empty`, including history retention and safe, scoped filesystem cleanup.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Run its tests with:

```sh
pnpm --filter @laoban/command-clean test
```
