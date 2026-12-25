# Inspection commands

Owns module listing, configuration inspection, graph inspection, variables, scripts and template inspection.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Run its tests with:

```sh
pnpm --filter @laoban/command-inspect test
```
