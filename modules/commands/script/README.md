# Script commands

Owns script invocation, selection, planning, dry runs, execution, result extraction and publication script planning. Runtime dependencies do not include the history, inspection, update or init command packages.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Run its tests with:

```sh
pnpm --filter @laoban/command-script test
```
