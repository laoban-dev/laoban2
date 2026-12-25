# Update commands

Owns managed-file generation, dependency validation and version updates. Tests use the inspection registrar to verify generated metadata.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Run its tests with:

```sh
pnpm --filter @laoban/command-update test
```
