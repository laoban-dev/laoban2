# laoban-cli

Application composition and command-line presentation.

```sh
npm run build
npm run laoban -- zip
npm run laoban -- zip --directory demos/typescript
```

The zip command archives the enclosing Git working tree, not just the invocation directory; it prints the published archive path. Uncommitted selected ordinary files are included. Git must be installed. This is a working CLI for ZIP only; script execution is not implemented yet.

Use `npm run test -w laoban-cli` after building.
