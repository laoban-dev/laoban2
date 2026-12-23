# laoban-module-discovery

Port of the Haskell authored module discovery, project identity, component definitions and selection contracts. No effective/inherited module knowledge is calculated yet.

## Discovery

`ModuleSource` separates finding workspace-relative POSIX module marker paths from reading the decoded documents. The native adapter uses the existing project directory walker and configuration document reader. It honours the existing Git and Laoban ignore rules, ignores nonordinary walker entries, and stops at nested working areas (any directory containing a `.laoban` marker, even an incomplete one). A module at the root is ordinary and has directory `.`.

`discoverModules` processes all discovered files in stable path order and uses ErrorsOr to accumulate independent errors and warnings. `parseModule` requires a nonblank, exact case-sensitive module name. Optional language/component must be nonblank strings when present; description must be a string when present. Missing metadata is represented by null. The untouched authored object is retained for later evaluation.

`links`, `devLinks`, and `peerLinks` are three independent typed sets of nonblank module names. Missing arrays mean empty sets; null, scalars and invalid elements are errors. Repeated names collapse in the typed sets but not the authored object. `dependencyLabels` combines these as one target with all its edge kinds. Duplicate module names are rejected before selection; unknown dependency endpoints are validated when constructing a module graph.

## Project and components

`discoverProject` composes the root lookup and metadata/module sources. The owning project's identity comes from its own `.laoban/laoban.yaml`, defaulting the name to the directory name and the description to null. Missing root configuration gives a warning and the same fallback identity. If present, malformed configuration is an error. `parents` are configuration references, not project references. `projects` references are validated and retained, but recursive project composition is deferred: discovery warns if references are present and lists only the owning project's modules.

Optional `.laoban/components.yaml` supplies descriptions and retains other authored metadata (e.g. architectural constraints); it does not declare membership. Group membership is derived from selected modules. Components are ordered by exact name, with the unassigned group last, and modules by exact name then directory. Component languages are the sorted distinct authored languages among selected modules. Empty groups are not displayed. No language inference is performed.

## Selection

`compileSelection` validates four case-sensitive regex patterns (module, component, project, folder) and annotates errors with the flag name. `matchesOwnedModule` intersects selectors against exact authored metadata, project name and portable root-relative module directory. Omitted patterns are unrestricted; missing fields do not satisfy an explicit selector. `projectView` projects the selected components without mutating the acquired project. Empty selection still shows the project.

Unlike Haskell's regex-tdfa engine, the TypeScript implementation uses JavaScript RegExp syntax, without implicit flags. Common anchoring, alternation and substring matching work identically; engine-specific expressions may differ.

```typescript
import {discoverLocalProject} from 'laoban-module-discovery/local';
import {compileSelection, projectView} from 'laoban-module-discovery';
import {valueOrThrow} from 'laoban-errors';

const project = valueOrThrow(await discoverLocalProject(process.cwd()));
const view = projectView(project, valueOrThrow(compileSelection({component: '^foundation$'})));
```

The CLI owns presentation, and the discovery library has no Commander or observability dependency. Test suites port Haskell metadata, dependencies, root lookup, independent failure, grouping and single-project acquisition/selection scenarios. Phase 4b also ports the owned-module graph tests; recursive composition and inherited knowledge tests will accompany those later phases.

```sh
pnpm --filter laoban-module-discovery test
```

## Module dependency graph (phase 4b)

`OwnedModule` retains the project key, project identity and original module payload, without changing the module's logical identity. `ownedModules` and `workspaceModuleGraph` adapt the acquired project; `buildModuleGraph` validates all owned modules, accumulating duplicate names and distinct missing targets with declaration locations and link categories. It then uses the reusable labelled graph constructor. A dependency declared in more than one category is one edge with a set of labels.

`modulesForProject` is a membership view of the graph (using identity keys, not display names). Unknown endpoints are rejected before any display selection. Cycles, including self-links, remain valid diagnostic data. A read-only graph command may show them; an execution plan will require separate DAG validation.

The domain graph constructor can accept already-acquired owned modules from different projects; recursive discovery/composition is still deferred. The CLI builds the graph only from the nearest project's own authored module metadata, not effective/inherited configuration.
