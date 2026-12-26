# @laoban/template-config

Discovers folder-based or explicitly registered templates and resolves their single-parent inheritance.
This package contains no module discovery, file generation or writes.

## Folder catalogue (recommended)

In `.laoban/laoban.yaml`:

```yaml
templates: templates
```

That path is relative to the declaring configuration, so it selects
`.laoban/templates`. Each immediate subdirectory is a named template. A module
selects one with `template: library` in its `module.laoban.yaml`.

All ordinary files below the selected template directory are managed, retaining
their relative paths, even nested and hidden files. Newly added files are
discovered on the next update. The only reserved descriptor is the
template's root `template.yaml`; if present it can declare language, parent,
explicit rendering/merge rules and create-if-missing initialisation groups.
Explicitly referenced source files are not duplicated as implicit files.
Without a descriptor, files are copied byte-for-byte and the module must state
its language. Deleting a template file does not delete existing module files.
Do not put authored source here unless you deliberately intend to manage it.

A module may replace the project catalogue with a workspace-relative path:

```yaml
name: '@example/my-module'
template: library
templates: .laoban/alternate-templates
```

That catalogue is independent, including inheritance resolution; it need not
contain the same names as the project catalogue. Discovery fails on missing
directories, missing selected names, malformed descriptors, unsafe paths or
links. Use `admin templates --json` to inspect the project catalogue and any
module override catalogues.

## Explicit registrations (also supported)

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

The `parse` field selects a named structured file codec. The CLI composition
root shares its registry with generation; the standard named codecs are
`json` and `yaml`. Standalone catalogue loaders and `parseTemplate` accept an
required `StructuredFileFormats` registry from `@laoban/config-discovery`.
Unregistered names fail validation, including in initialisation groups and
module-specific catalogues. Descriptor decoding uses the same registry, selecting by file extension with legacy YAML fallback.

A structured file can opt into `preserveFormatting: true` when its codec
supports scoped field edits (the built-in YAML codec does). This requires
a single source with no language or module file contribution. The ordinary
injection merge still determines the result; only changed top-level fields
are edited in the authored bytes, preserving comments outside edited fields.
Generation fails if the edited bytes do not reproduce the merged document.
