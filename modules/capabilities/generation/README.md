# @laoban/generation

Pure module generation (phase 15b): an effective module context, an effective
template, and a map of source bytes produce ErrorsOr<GeneratedFiles>.
`acquireGenerationSources` is the separate, read-only acquisition adapter.
There is no updater and no mutation of input bytes, module knowledge or disk.

Example template:

```yaml
language: typescript
files:
  - file: package.json
    parse: json
    template: dollarsBrace
    inject:
      - from: buildDefaults
        to: scripts
      - from: moduleDetails.custom
        to: config.custom
  - file: readme.md
    target: README.md
    template: dollarsBrace
```

Module metadata can contribute to any declared structured target:

```yaml
name: '@example/library'
template: typescript
links: ['@example/errors']
devLinks: ['@example/test']
contributions:
  package.json:
    scripts:
      test: node --test
```

The existing module dictionary is extended with `moduleDetails` (the authored
metadata), `languageContributions` (language-specific typed values) and the
effective string `language`. The existing dollarsBrace engine renders target
names and text; use `${moduleName|json}` outside JSON quotes for safe string
escaping and native JSON values. Injection `from` is a typed template expression
without the surrounding dollarsBrace delimiters. `to` is a dotted path, with
double-quoted segments for keys containing dots (e.g. `dependencies."@a/b.c"`);
the empty string injects an entire object. Missing source values fail; false and
zero are retained. Injection into nested fields uses the records merge.

Each declared structured target is merged in this order:

1. Language contribution for the target (if any).
2. Ancestor to child template file fragments, each followed by its injections.
3. Module contributions for that target.

Use the existing deepCombineTwoObject semantics: nested object merge, arrays
concatenate, null is missing, later scalar wins. This merge is associative for
shape-compatible inputs but not generally associative when a field changes type,
so declared order is part of the contract. Structured roots must be objects.
Plain copies retain binary bytes, with the last inherited file winning.
Conflicting ownership or parse formats, undeclared module contribution targets,
unsafe/reserved targets, case aliases, file/parent conflicts, missing sources and
malformed documents fail rather than return a partial plan.

Language adapters are supplied by an open registry. The included TypeScript
adapter provides package name/description and maps links, devLinks and peerLinks
to dependencies, devDependencies and peerDependencies on a declared structured
package.json. It defaults to pnpm's workspace:*; override with the
workspaceDependencyVersion variable. No descriptor is silently created if not
declared by a template. Other languages can use ordinary file templates or add
their own registered contributor.

Initialisation groups are returned separately, with rendered sentinels and
create-if-missing files. Phase 15c will handle target existence, write safety,
preview and installation. Generation rejects conflicting targets even across
groups rather than choosing an ambiguous owner.
