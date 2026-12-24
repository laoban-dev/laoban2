# @laoban/runtime-config

Optional machine-local runtime configuration at the invocation workspace root, `.laoban/config.yaml`:

```yaml
local:
  workers: 6
```

Default: the number of logical CPUs available to Node (`os.availableParallelism()`), respecting platform CPU availability. Use `-w 1` or `local.workers: 1` to request serial execution. The count must be a positive safe integer. An absent file, empty object or omitted local worker field uses the default. Invalid YAML, null, unknown fields, non-object documents, invalid worker counts and nonordinary files are errors. The TypeScript design deliberately nests workers under `local` to allow future local settings (unlike the Haskell flat worker field).

The caller supplies its canonical workspace root and the existing LocalFileAccess port. Load exactly one optional file; do not search ancestors or read child projects' runtime settings. These settings are not inherited configuration contributions or template variables. The CLI validates the file even with an override, then chooses CLI override > file > default. Plan inspection and dry runs do not read it.

The file is already ignored by Git. Session recording flags default independently: `session: {metadata: true, plan: false, events: false, result: true}`. Unknown keys and non-boolean settings fail validation. Mandatory instance logs are not disabled by these switches.

```sh
pnpm --filter '@laoban/runtime-config' test
```

A tracked `.laoban/config.example.yaml` is supplied with the repository and initialisation demos. Copy it to `config.yaml` only to override defaults; the actual config remains machine-local and ignored.

The scripts debug message includes provenance: `(CPU default)`, `(.laoban/config.yaml)` or `(--workers)`, including an explicit value equal to the CPU count.
