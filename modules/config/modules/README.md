# @laoban/module-discovery

Port of the Haskell authored module discovery, project identity, component definitions and selection contracts. Effective module contexts are constructed independently of metadata listing and dependency graph inspection.

## Discovery

`ModuleSource` separates finding workspace-relative POSIX module marker paths from reading the decoded documents. The native adapter uses the existing project directory walker and configuration document reader. Host path operations are explicitly supplied by the existing filesystem port, while authored module marker paths remain portable. It honours the existing Git and Laoban ignore rules, ignores nonordinary walker entries, and stops at nested working areas (any directory containing a `.laoban` marker, even an incomplete one). A module at the root is ordinary and has directory `.`.

`discoverModules` processes all discovered files in stable path order and uses ErrorsOr to accumulate independent errors and warnings. `parseModule` requires a nonblank, exact case-sensitive module name. Optional language/component/role must be nonblank strings when present; description must be a string when present. Missing metadata is represented by null. The untouched authored object is retained for diagnostics; effective consumers use the resolved metadata.

`links`, `devLinks`, and `peerLinks` are three independent typed sets of nonblank module names. Missing arrays mean empty sets; null, scalars and invalid elements are errors. Repeated names collapse in the typed sets but not the authored object. `dependencyLabels` combines these as one target with all its edge kinds. Duplicate module names are rejected before selection; unknown dependency endpoints are validated when constructing a module graph.

## Project and components

`discoverProject` composes the root lookup and metadata/module sources. The owning project's identity comes from its own `.laoban/laoban.yaml`, defaulting the name to the directory name and the description to null. Missing root configuration gives a warning and the same fallback identity. If present, malformed configuration is an error. `parents` are configuration references, not project references. `projects` references are validated and retained, but recursive project composition is deferred: discovery warns if references are present and lists only the owning project's modules.

Optional `.laoban/components.yaml` supplies descriptions and retains other authored metadata (e.g. architectural constraints); it does not declare membership. Group membership is derived from selected modules. Components are ordered by exact name, with the unassigned group last, and modules by exact name then directory. Component languages are the sorted distinct authored languages among selected modules. Empty groups are not displayed. No language inference is performed.

## Selection

`compileSelection` validates four case-sensitive regex patterns (module, component, project, folder) and annotates errors with the flag name. `matchesOwnedModule` intersects selectors against resolved module metadata, project name and portable root-relative module directory. Omitted patterns are unrestricted; missing fields do not satisfy an explicit selector. `projectView` projects the selected components without mutating the acquired project. Empty selection still shows the project.

Unlike Haskell's regex-tdfa engine, the TypeScript implementation uses JavaScript RegExp syntax, without implicit flags. Common anchoring, alternation and substring matching work identically; engine-specific expressions may differ.

```typescript
import {createLocalModuleServices} from '@laoban/module-discovery/local';
import {standardFileFormats} from '@laoban/config-discovery';
import {yamlFileFormat} from '@laoban/yaml-format';
import {createLocalWalker} from '@laoban/directory-walker-local';
import {localFileAccess,readLocalDirectoryEntries,readLocalTextFile} from '@laoban/filesystem-local';
const {walkProjectFilesWith}=createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);
const {discoverLocalProject}=createLocalModuleServices(localFileAccess,walkProjectFilesWith,standardFileFormats(yamlFileFormat));
import {compileSelection, projectView} from '@laoban/module-discovery';
import {valueOrThrow} from '@laoban/errors';

const project = valueOrThrow(await discoverLocalProject(process.cwd()));
const view = projectView(project, valueOrThrow(compileSelection({component: '^foundation$'})));
```

The CLI owns presentation, and the discovery library has no Commander or observability dependency. Test suites port Haskell metadata, dependencies, root lookup, independent failure, grouping and single-project acquisition/selection scenarios. Phase 4b also ports the owned-module graph tests; Phase 4d ports single-project inherited knowledge; recursive composition remains deferred.

```sh
pnpm --filter '@laoban/module-discovery' test
```

## Module dependency graph (phase 4b)

`OwnedModule` retains the project key, project identity and original module payload, without changing the module's logical identity. `ownedModules` and `workspaceModuleGraph` adapt the acquired project; `buildModuleGraph` validates all owned modules, accumulating duplicate names and distinct missing targets with declaration locations and link categories. It then uses the reusable labelled graph constructor. A dependency declared in more than one category is one edge with a set of labels.

`modulesForProject` is a membership view of the graph (using identity keys, not display names). Unknown endpoints are rejected before any display selection. Cycles, including self-links, remain valid diagnostic data. A read-only graph command may show them; an execution plan will require separate DAG validation.

The domain graph constructor can accept already-acquired owned modules from different projects; recursive discovery/composition is still deferred. The CLI builds the graph from the nearest project's resolved module metadata, including inherited dependency declarations.

## Module knowledge

`loadWorkspace(files, modules, start, formats, syntax?, functions?)` strictly acquires the nearest workspace's configuration graph, canonicalises it, then loads the owning project's modules and component definitions through the already established ports. Unlike metadata-only inspection, a missing root configuration is an error. The root authored document is read once: project identity and canonical contributions come from the same acquisition. Duplicate module names and invalid configuration fragments (even excluded ones) fail before selection. Child composition is still intentionally deferred with a warning.

`prepareWorkspace` constructs a prepared, read-only project context containing the ordered contributions, complete local module set and component membership. It does not evaluate inheritance or resolve scripts. `moduleContexts(paths, selection, workspace)` interprets selected modules only; `moduleContextsMatching(paths, predicate, workspace)` accepts a consumer-supplied predicate. `projectModuleContexts` is the corresponding per-project operation. Independent module guard errors and warnings accumulate. `currentModuleDirectory(paths, absoluteDirectory, workspace)` chooses the innermost containing module without evaluating any module dictionary.


### Module metadata inheritance

Module descriptors retain arbitrary structured fields at the top level. Use
`parents` to refer to module metadata fragments relative to the declaring
file, with the same extension inference, canonical path identity, ordered
parent graph and cycle detection used for project configuration.

```yaml
# .laoban/module-defaults/portable.yaml
role: Portable
component: knowledge
settings: {strict: true}
```

```yaml
# modules/parser/module.laoban.yaml
parents: [../../.laoban/module-defaults/portable]
name: parser
settings: {strict: false}
```

The local descriptor must declare its own name. Parent contributions are
unconditional (no `inheritedBy`) and later values replace earlier values
whole, including arrays, objects and explicit null/false custom values.
A common ancestor contributes once. The descriptor wins over its parents.
The structural `parents` reference is not part of the resulting dictionary.
Scripts, guards, generation, graph/impact, selection and architecture consume
the same resolved module fields; the original descriptors are not rewritten.
Changes to any included metadata parent invalidate impact conservatively.

`role` is one optional nonblank scalar, independent of `component`. Use
`laoban admin modules --role Portable` to inspect roles. The obsolete plural
`roles` field is rejected; use `role: adapter` instead of
`roles: [adapter]`. Membership enforcement is a separate opt-in architecture
policy (see [architecture policies](../architecture/README.md)).

### Variables

`mergeVariables` is an associative right-biased shallow merge with identity `{}`. Explicit null, false, arrays and objects replace earlier values atomically at their property key. It does not deep merge.

For every module, all inheritance guards see **one seed dictionary**: the merged unguarded contributions plus authoritative module and path knowledge. Guarded contributions cannot bootstrap one another. After selection, the included configuration fields are merged in their original precedence order and the derived fields applied again.

The resulting dictionary contains:

- Nonstructural configuration fields and flattened `properties` (properties override other fields in the same contribution). Identity, parent/project declarations and script definitions are not inherited variables.
- Calculated `variables` definitions merge by name across selected contributions; later definitions override earlier ones. The template library evaluates them lazily against the current dictionary, with actual root values taking precedence.
- `module`: resolved module metadata, including inherited custom fields.
- `component`: full local authored definition, authoritative assigned name, and sorted distinct authored languages of all its members, not just selected members.
- `project`: owning project's name and optional description.
- `language` (only if authored), `moduleName`, `laobanDirectory`, `moduleDirectory`, `moduleOffset` (relative to owning project, `.` for root), and `projectOffset` (the relative path back to the owning project, `.` at root).

The derived keys are reserved, even when absent: configuration cannot supply an inferred language. Absolute paths use forward slashes. Language is authored, not inferred from templates. Environment, positional arguments and selected group names will be added by invocation planning.

`importantVariables(context)` projects the same dictionary: retains declared properties, module-specific flags, names/descriptions and derived path fields, omits bulky linkage/template metadata and ancillary configuration. `contextProgramVariables(paths, context)` uses selected configuration plus owning project identity and directory, without module-specific derived values. Neither evaluates guards again.

`resolveModuleScripts(paths, context)` uses the stored contribution selection and same executor syntax to resolve complete script definitions with the existing script-config library. Missing required script fields can fail here while variables inspection succeeds. Step guards, reference expansion, invocation arguments, executors and scheduling remain separate.

### Inspection

```sh
pnpm run laoban admin variables --directory demos/typescript -m '^hello$'
pnpm run laoban admin variables --directory demos/typescript -m '^hello$' --full --json
pnpm run laoban admin scripts --directory demos/typescript -m '^hello$' --json
```

These use the prepared workspace and existing intersecting selection options. Config acquisition happens before filtering; filtering does not affect inherited knowledge or component language summaries. See [CLI](../../cli/README.md#effective-module-knowledge).

### Git impact selection (Phase 10)

`moduleImpact(paths, root, members, changes)` is pure. Attribute Git's relative paths to the innermost module (whole path segments, not string prefixes). Shared configuration, unowned paths and removed module markers invalidate all modules. Otherwise compute reverse closure through links/devLinks using @laoban/graph. Unchanged prerequisites are not added. Peer-only links do not contribute. The result separates directly changed and affected names. Full-validation snapshots set `fullValidation: true`; `changed` contains only attributable module names, or null when no reliable baseline is available. Cycles terminate and duplicate paths do not duplicate work.

Historical impact compares the exact before and after revisions. Each module
graph is validated once and reused for reverse closure including peer links.
The version 2 receipt retains the revision identities, paths, directly changed
and affected modules, full-validation flag and missing-evidence reasons, not
intermediate graph objects. Ordinary make still excludes peer-only links.


`localGitChanges(root)` is the local adapter, exported from `@laoban/node-git`. It invokes Git without a shell, reads NUL-separated paths, and treats a rename as a deletion plus an addition. It unions staged, unstaged and non-ignored untracked paths; a clean tree uses HEAD^..HEAD. Missing/unusable history conservatively returns an all-modules snapshot. It never changes the index or writes a baseline. The CLI uses a full snapshot if graph validation fails and records the reason. Explicit build bypasses Git for impact selection.

`localGitSnapshot(directory)` is the separate session metadata adapter. It reads the enclosing repository's full HEAD SHA and commit message, and sorted, distinct repository-relative dirty paths using NUL-separated porcelain status (staged, unstaged, deleted and non-ignored untracked files; both rename endpoints). It never substitutes last-commit paths for uncommitted changes. An unborn repository has null commit fields; missing/unavailable Git is represented explicitly rather than as clean. The CLI records this independently of make/build/failing selection.

```sh
pnpm --filter '@laoban/module-discovery' test
```

### Project release knowledge

Strict workspace acquisition reads the optional, ordinary .laoban/version.yaml
file, decodes it using the configuration document parser, and validates its
version and high-water marks. A missing file is valid for unversioned projects.
The current SemVer string (`version`) and its derived `releaseTag` (`next` for
prereleases, `latest` otherwise) are reserved in module and workspace dictionaries;
counters remain internal to version
acquisition and update. A project-level `template` selects a separate root
generation context and does not change the dependency graph.

## Qualitative technical debt

The optional workspace files `.laoban/debt-types.yaml` and `.laoban/debt.yaml`
have different lifecycles. The former defines the review vocabulary; the latter
records known findings. Missing files mean an empty vocabulary/inventory, not
proof of code quality.

Debt types use the existing local configuration `parents` graph (including
relative paths, extension inference, declaration-order precedence, shared
ancestors and cycle diagnostics). For example:

```yaml
parents:
  - bundles/debt-types
performance:
  inScope: false
  reason: Defer performance review until core capabilities are stable.
```

Each effective named type needs a non-empty description. `inScope` defaults to
true; `reason` is optional. Explicit fields override earlier contributions,
so a local scope override does not have to repeat the inherited description.
Types are workspace-wide, not selected by individual module/language guards.

Example debt inventory (illustrative):

```yaml
execution:
  inconsistent-failure-handling:
    type: error-handling
    description: Script executors report failures inconsistently.
    impact: high
    evidence: Compare the failure paths of the supported executors.
    resolution: All executor failures have consistent structured diagnostics.
```

Component names must be declared in `components.yaml` (even if a component has
no modules yet). Finding IDs are unique within a component; type names must
exist in the effective vocabulary. Optional fields are `impact`, `evidence`,
`resolution` (non-empty text) and `affectedModules` (a list of non-empty
module identifiers for reviewer context). The latter is descriptive, not a
second source of module membership. Findings remain authored in Git; changing
a type's scope retains those findings. No ordinary build gates on debt.
