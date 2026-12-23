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
- `--focus <systems>`: restrict enabled observers to comma-separated systems. Does not enable them. Currently `files` and `zip` (also `laoban:files` and `laoban:zip`); unknown names fail before running the command. List available systems with `admin systems`.

Metrics names: `zip`, `zip.failure`, `zip.files.zipped`, `files.directories.visited`, `files.directories.ignored`, `files.ignored`. The failure counter appears only if incremented. Directory counts describe walker decisions, not files inside pruned subtrees. Profile stages: `zip.total`, `zip.write`, `files.walk`, `files.read`, `files.read.file`. Timings are cumulative and nested; do not add them to calculate wall-clock time.

Observations are per invocation and printed after the command even when it fails. Without options the archive path remains the sole normal output. Parser errors and help are handled before running command actions. The current implementation is runtime instrumentation, not persisted per-commit project quality metrics or session logs. Script execution is not implemented yet.

Use `pnpm --filter laoban-cli test` after building.
