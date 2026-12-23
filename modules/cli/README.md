# laoban-cli

Application composition and command-line presentation. Commander is isolated in the `laoban-cli-commander` adapter. The application registers portable command descriptions and handlers with the `laoban-cli-transport` port. Only the executable selects the actual adapter. The same command registration can be tested using the memory adapter.

```sh
pnpm run build
pnpm run laoban --help
pnpm run laoban zip --help
pnpm run laoban zip
pnpm run laoban zip --directory demos/typescript
pnpm run laoban zip --metrics --profile --debug
pnpm run laoban --focus files zip --metrics --profile
pnpm run laoban admin systems
```

The ZIP command archives the enclosing Git working tree, not just the invocation directory; it prints the published archive path. Uncommitted selected ordinary files are included. Git must be installed.

## Observability

Global options can precede or follow a command:

- `--metrics`: attempts, failure counts, visited/ignored directories, ignored files, zipped files.
- `--profile`: elapsed stage durations, summarized in milliseconds.
- `--debug`: diagnostic messages.
- `--focus <systems>`: restrict enabled observers to comma-separated systems. Does not enable them. Currently `files`, `modules` and `zip` (also the corresponding `laoban:` prefixes); unknown names fail before running the command. List available systems with `admin systems`.

Metrics names: `zip`, `zip.failure`, `zip.files.zipped`, `files.directories.visited`, `files.directories.ignored`, `files.ignored`. The failure counter appears only if incremented. Directory counts describe walker decisions, not files inside pruned subtrees. Profile stages: `zip.total`, `zip.write`, `files.walk`, `files.read`, `files.read.file`. Timings are cumulative and nested; do not add them to calculate wall-clock time.

Observations are per invocation and printed after the command even when it fails. Without options the archive path remains the sole normal output. Parser errors and help are handled before running command actions. The current implementation is runtime instrumentation, not persisted per-commit project quality metrics or session logs. Script execution is not implemented yet.

Use `pnpm --filter laoban-cli test` after building.

## Module and component inspection

```sh
pnpm run laoban admin modules
pnpm run laoban admin components
pnpm run laoban admin modules --directory demos/typescript
pnpm run laoban admin modules -c '^foundation$' -m 'graph'
pnpm run laoban admin modules --folder '^modules/utils/'
pnpm run laoban admin components --project '^laoban$' --json
pnpm run laoban admin modules --metrics --profile --focus files,modules
```

The nearest ancestor containing `.laoban` owns the workspace. Nested working areas own their own modules and are not implicitly traversed. `--directory` specifies an existing directory instead of the current working directory; neither command changes process cwd. `--module/-m`, `--component/-c`, `--project` and `--folder` are case-sensitive JavaScript regex selectors and intersect. Folder matching uses workspace-relative forward-slash paths.

Modules display project, component and member rows with descriptions, language and relative directory. Components display component counts and sorted distinct known languages of the selected modules instead of individual module rows. Both offer `--json`: an absolute root and project object (name, description, directory, shared, components, projects). Components include name (null if unassigned), description, languages and moduleCount; only the modules command includes member metadata. The project remains visible with no matching modules. Recursive child projects are deferred and a warning explains when declared references are not traversed.

Warnings and expected failures go to stderr; malformed modules and duplicate names are validated before filtering. No partial listing is produced for invalid configuration. Without optional observability output, JSON is machine-readable. The `files` system observes `modules.load` (including failures); the `modules` system observes `modules.select` and reports selected counts in debug mode.

Configuration inheritance, graph construction and script execution remain future phases.
