# Laoban 2 — TypeScript

Bootstrap of the Haskell design. All 19 package boundaries and declared links are retained. Packages are placeholders except for the CLI smoke test.

## Development

Requires Node.js 22+ and npm.

```sh
npm install
npm run build
npm test
npm run laoban
```

The original TypeScript and standard demos are retained as fixtures. The TypeScript demo uses pnpm independently of this npm workspace. The CLI does not yet execute scripts.

Next: port outcome, graph, DAG and template contracts and tests from the Haskell reference.
