# Laoban 2 — TypeScript

Laoban 2 follows the Haskell design, reusing proven generic TypeScript libraries from COBOL-TS where their contracts fit.

## Development

Requires Node.js 22+ and npm.

```sh
npm ci
npm run build
npm test
npm run laoban
```

The root test command builds all workspace packages and runs their Node test suites. Imported COBOL-TS tests use the standalone Jest `expect` assertions and native Node test/mocking infrastructure. The lockfile fixes the toolchain.

## Foundation

- [ErrorsOr](modules/utils/errors/README.md): expected failures and composable warnings.
- [Records](modules/utils/records/README.md): object combination and paths.
- [Graph](modules/utils/graph/README.md): graph contracts and dependency closures.
- [Topological sort](modules/utils/topological-sort/README.md): dependency generations and cycle diagnostics.
- [Planned graph](modules/utils/planned-graph/README.md): validated numbered downstream adjacency.

These replace the empty outcome and DAG packages from the bootstrap. Other packages remain scaffolding; neither script execution nor scheduling has been implemented. The planned graph and topological sort are preparation capabilities, not generation-based execution.

The original TypeScript and standard demos remain fixtures. The TypeScript demo uses pnpm independently of this npm workspace.
