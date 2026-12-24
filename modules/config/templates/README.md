# @laoban/template-config

Discovers registered templates and resolves their single-parent inheritance.
This package contains no module discovery, file generation or writes.

In `.laoban/laoban.yaml` (or an unguarded parent contribution):

```yaml
templates:
  typescript: templates/typescript/template.yaml
  library: templates/library/template.yaml
```

Paths are relative to the configuration declaring them, not the current
directory. Later unguarded configuration contributions replace earlier
registrations by name. No registry means legacy authored-only module knowledge;
once a registry exists, a named module template must resolve. A registry cannot
itself be guarded: a template's effective language is needed to evaluate those
guards.

`templates/typescript/template.yaml`:

```yaml
language: typescript
files:
  - tsconfig.json
  - file: package.json
    parse: json
    template: dollarsBrace
  - file: readme.md
    target: README.md
    ownership: managed
    template: dollarsBrace
initialise:
  whenMissing: src/index.ts
  files:
    - file: index.ts
      target: src/index.ts
      template: dollarsBrace
```

`templates/library/template.yaml`:

```yaml
parent: typescript
files:
  - file: library-package.json
    target: package.json
    parse: json
```

A module selects `template: library` in its module.laoban.yaml. The effective
language is the nearest declared language, before language guards and component
grouping. A matching explicit module language remains supported; a conflicting
one is an error. A selected template must have a language either from its lineage
or from the module.

`parseTemplate` validates declarations, `resolveTemplates` is a pure graph
projection, and `loadTemplateCatalog` uses the injected LocalFileAccess port.
Every registered template is validated, including unused templates; missing
parents or cycles fail. The effective file and initialisation arrays retain
ancestor-first order and the actual declaring directory for each source.

File strings copy bytes to the same relative path; object forms support
`target`, `template: dollarsBrace`, `parse: json|yaml`, `inject: [{from,to}]`,
and `ownership: managed|create-if-missing`. Initially created files always have
create-if-missing ownership. Initialisation groups record a `whenMissing`
sentinel; existence checks and installation are handled by the separate update planner.

`pnpm laoban admin templates --json` shows declared and effective definitions
without generating or writing any files.
