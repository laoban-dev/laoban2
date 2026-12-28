# ZIP commands

Owns the ZIP command and its archive/observability integration tests.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Project archive selection excludes durable local `.laoban/state/` even if a
project keep rule matches it. Review archives remain source and explicitly
selected evidence, not a copy of local task or recovery state.

Run its tests with:

```sh
pnpm --filter @laoban/command-zip test
```
