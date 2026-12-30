# Inspection commands

Owns module listing, configuration inspection, graph inspection, variables, scripts, template inspection and architecture reporting. The architecture report renderer groups existing findings by declared component, module or defect without changing the policy evaluation or JSON contract.

`laoban admin metrics check` (also `admin quality check`) renders the normal
architecture summary and actionable membership and role-dependency details
when those policies are enabled. Invalid project configuration is reported before acquisition. The
structured evidence and enforcement use the same architecture collector.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Run its tests with:

```sh
pnpm --filter @laoban/command-inspect test
```

Migration commands are documented in [command-migration](../migration/README.md).

## Project validation

`laoban admin validate` is read-only and validates the complete discovered
workspace. It reports grouped causes; `--full` lists individual findings and
`--json` returns the structured findings and groups. A failed validation exits
non-zero. No install, build or tests are invoked.

The first rule recognises the standard TypeScript bundle's resolved
`pnpm -r run build` workflow and requires a non-empty `scripts.build` in the
actual package manifest of each compile-enabled module, including the default
when the flag is absent. Custom/non-TypeScript workflows and compile-disabled
modules are not assumed to need that script. Migration readiness uses the
same rule against the proposed generation plan, rather than stale generated
files. This is a static contract check, not proof that a build will succeed.
