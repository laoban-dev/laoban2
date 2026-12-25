# @laoban/command-history

Historical status, profile, metrics and session CLI commands.

Registers `admin status`, `admin profile`, `admin metrics` and `admin sessions` through the CLI transport port. Uses injected filesystem and observation services, not the application composition. Tests exercise the real parser and historical fixtures without booting the root CLI.

Run locally with `pnpm --filter @laoban/command-history test` (no dist required).
