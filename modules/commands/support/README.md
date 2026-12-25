# @laoban/command-support

Shared command options, observability and diagnostics.

Shared reusable CLI boundary helpers. Runtime dependencies are only errors and observability; Commander is a dev-only dependency. No workspace discovery, session, generation, execution or command-family dependency. The test-only fixture uses the Commander adapter and captures output independently per invocation; it does not import any command or the root CLI.

Run locally with `pnpm --filter @laoban/command-support test` (no dist required).
