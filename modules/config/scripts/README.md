# laoban-script-config

Port of the Haskell pure script configuration model. Parsing, local validation, associative composition and final resolution are independent of invocation planning, execution and CLI.

## Authoring and canonical fragments

Scripts can be strings, lists or objects with `description`, `script` and default step options. Steps are strings or objects with `command`, optional `name`, `dependsOn` and overrides.

```yaml
scripts:
  compile:
    description: Compile the project
  check:
    description: Check the project
    script:
      - script:compile
      - command: script:test
```

A language contribution may supply compile steps while a common fragment supplies the description. Keep module-specific ordering policies in the relevant language implementation; a native workspace compile does not use linksOrder. `parseScriptFragments` rejects unknown fields, invalid types, blank required text and invalid scope. `validateScriptFragments` checks local duplicate step names, commands and compiled guards without requiring completeness or resolving prerequisite names.

`mergeScriptFragments` has identity `{}` and is associative: step lists append in order; descriptions and individual defaults use last-present precedence. False, explicit null guard values and empty prerequisite lists are not treated as absence. Steps themselves are complete authored entries, not merged by name.

## Effective scripts

`resolveScripts` requires a nonempty description and at least one step, then resolves numeric IDs (starting at 1) and named prerequisites. Absent `dependsOn` means every preceding step; an explicit empty list means none. Named references can be forward or cross-fragment; unknown names, duplicate step names and cycles are errors. The graph and topological-sort libraries check cycles.

Executor syntax is open: `executorSyntax(['http'])` adds a recognized prefix without changing the parser. Recognized standard prefixes: `shell:` and `file:` (module scope), `global:` (workspace shell). Unrecognized prefixes remain shell text (including Windows paths and URLs). `script:` is composition, not an executor; an individual reference cannot set scope. Executor bodies must be nonblank.

Resolved defaults: guard true, linksOrder false, make false, stopOnError true, status false; singleton, directory and osGuard remain unset (null in the effective view). Scope override is separate from policy. Script references retain their names/templates; expansion and execution are later phases.

## Guards

A guard may be a literal or an object with `value` plus optional `default` and `equals`. Only value is templated, and native values remain typed. Missing is distinct from false, null and zero; fallback is used only on missing. Equality is structural and noncoercing. Empty arrays and objects are truthy. `compileGuard` retains a reusable evaluator; `evaluateGuardDecision` distinguishes missing, rejection, fallback rejection and equality mismatch. Custom template functions can be supplied at validation and compilation.

Run tests after building: `pnpm --filter laoban-script-config test`.
