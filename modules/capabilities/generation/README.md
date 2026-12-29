# @laoban/generation

Pure module generation (phase 15b): an effective module context, an effective
template, and a map of source bytes produce ErrorsOr<GeneratedFiles>.
`acquireGenerationSources` is the separate, read-only acquisition adapter.
Generation itself never mutates input bytes, module knowledge or disk.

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

For single-source structured files without language or module contributions,
`preserveFormatting: true` uses the registered codec's scoped field-editing
port instead of whole-document serialization. It retains comments outside
edited fields while checking that the resulting document equals the ordinary
merge. Unsupported codecs or mixed-source targets fail explicitly.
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
create-if-missing files. The separate update planner handles target existence, write safety,
preview and installation. Generation rejects conflicting targets even across
groups rather than choosing an ambiguous owner.


## Updating modules

```sh
pnpm laoban admin update --dry-run
pnpm laoban admin update --module '^@laoban/errors$' --dry-run --json
pnpm laoban admin update
pnpm laoban admin update --all
```

From inside a module the default is the current module; otherwise all matching
modules are selected. Use the existing module, component, project and folder
selectors or `--all` to override current-module scope. Modules without effective
templates are reported as skipped. The CLI validates the full workspace module
graph before planning any generated files or version changes. Unknown targets
of links, devLinks and peerLinks are rejected even in unselected or untemplated
modules; cycles retain the existing graph semantics and are not rejected by
update. External package dependencies are not internal links. Dry run performs
identical validation, acquisition and preflight without creating directories,
writing files or recording sessions.

| Current target | managed | create-if-missing |
| --- | --- | --- |
| Missing | create | create |
| Identical bytes | unchanged | unchanged |
| Different ordinary file | replace | preserve |
| Directory, symlink or special file | error | error |

For initialisation, an existing ordinary sentinel (file or directory) skips the
whole group. A missing sentinel enables its create-if-missing files, preserving
existing files. If a group creates its sentinel file, it writes that one last.
A sentinel generated by an unrelated group/ordinary target is ambiguous and
rejected. Prefer a file sentinel over a directory if recovery from partial
initialisation matters.

`planModuleUpdate` is a pure function of generated files and a target snapshot.
`prepareUpdates` acquires shared template bytes once per invocation, renders and
preflights all selected modules before any mutation. `applyUpdates` rechecks
the entire relevant snapshot before the first write and each affected target
before applying. The native adapter in `@laoban/node-generation` walks ordinary path segments, rejects case
aliases, symlinks, other special files and nested module/workspace boundaries,
creates missing directories only during application, uses exclusive creation
for new files and temporary sibling/rename for replacing managed files. The
existing file's permission bits are preserved for replacements. It never
deletes obsolete, user-owned or unrelated files.

A filesystem update is not a workspace transaction: an I/O error can leave
some earlier files written, or newly created directories; diagnostics identify
completed writes. Re-running the command is normally safe and idempotent.
Do not run concurrent writers or maliciously change path ancestors during an
update: the checks are not a cross-process lock or a sandbox.

### Project-root templates and release version

A project-level `template` in .laoban/laoban.yaml selects a template for the
workspace root, independently of module templates. Its generation context uses
the project identity, directory "." and the selected template language; it is
never added to discovery or the module graph. Root generation reuses ordinary
source acquisition, template rendering, conflict detection and update planning.
The current version from version.yaml is the reserved string variable `version`;
`releaseTag` is `next` for prereleases and `latest` otherwise. Prerelease counters are internal. The CLI preflights version updates through a separate
update access rooted at .laoban and applies them with the generated plan.

### Structured formats

The generation engine accepts a `formats` registry in `GenerationOptions`.
Each named codec implements `parse(source, bytes)` and `serialise(document)`
returning ErrorsOr values. The engine retains the existing object validation,
ordered merge and injection semantics; the codec is only responsible for
conversion between bytes and document values. The same registry is supplied to
template validation from the CLI composition root. Standalone callers must explicitly supply their registry. A supplied registry is
authoritative; unregistered formats are rejected, not treated as YAML.
