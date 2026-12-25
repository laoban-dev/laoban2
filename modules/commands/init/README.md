# Initialisation commands

Owns `init`, demo discovery, destination selection, and safe initialisation. Integration tests also exercise update and script planning against the generated demos.

The command registrar accepts a narrow service interface and a CLI transport. Native adapters are assembled by the root CLI; tests can register this package directly, without importing the root application.

Run its tests with:

```sh
pnpm --filter @laoban/command-init test
```
