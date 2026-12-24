# laoban-runtime-config

Optional machine-local runtime configuration at the invocation workspace root, `.laoban/config.yaml`:

```yaml
local:
  workers: 6
```

Default: one worker. The count must be a positive safe integer. An absent file, empty object or omitted local worker field uses the default. Invalid YAML, null, unknown fields, non-object documents, invalid worker counts and nonordinary files are errors. The TypeScript design deliberately nests workers under `local` to allow future local settings (unlike the Haskell flat worker field).

The caller supplies its canonical workspace root and the existing LocalFileAccess port. Load exactly one optional file; do not search ancestors or read child projects' runtime settings. These settings are not inherited configuration contributions or template variables. The CLI validates the file even with an override, then chooses CLI override > file > default. Plan inspection and dry runs do not read it.

The file is already ignored by Git. Session recording flags default independently: `session: {metadata: true, plan: false, events: false, result: true}`. Unknown keys and non-boolean settings fail validation. Mandatory instance logs are not disabled by these switches.

```sh
pnpm --filter laoban-runtime-config test
```
