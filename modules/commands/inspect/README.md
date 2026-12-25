# Inspection commands

Owns module listing, configuration inspection, graph inspection, variables, scripts, template inspection and architecture reporting. The architecture report renderer groups existing findings by declared component, module or defect without changing the policy evaluation or JSON contract.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Run its tests with:

```sh
pnpm --filter @laoban/command-inspect test
```

Migration commands are documented in [command-migration](../migration/README.md).
