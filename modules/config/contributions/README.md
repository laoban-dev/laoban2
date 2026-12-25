# @laoban/config-discovery

Workspace-root identification and authored document acquisition. Ports the Haskell local discovery, decoding, recursive configuration contribution and inspection contracts.

## Ports and acquisition

`LocalFileAccess` supplies canonical path resolution, target inspection and byte reads. The local adapter composes `@laoban/filesystem-local`; the policy can be tested with memory implementations. `findWorkspaceRoot` identifies the nearest enclosing `.laoban` directory, even if its `laoban.yaml` is missing. It checks that the starting directory exists and is a directory; it never searches upwards from an invalid path or changes the current working directory.

`findConfigFile` additionally requires `.laoban/laoban.yaml` in that nearest workspace. It does not fall back to an ancestor with complete configuration.

`readLocalDocument` uses the injected path operations, binary reader and `decodeDocument`. The required `StructuredFileFormats` registry selects a codec by case-insensitive filename extension. Unregistered extensions (including extensionless files and `.yml`) retain the legacy YAML fallback. Explicit template parse names must be registered. JSON is parsed strictly. YAML is limited to one strict document with string keys, no duplicate keys, finite JSON-compatible values and no cyclic aliases. Unknown YAML tags and parser warnings are treated as errors, and alias expansion is bounded. Invalid UTF-8, read errors and malformed documents produce contextual `ErrorsOr` results. Raw authored values (including null, false and unknown fields) are retained.

```typescript
import {findWorkspaceRoot, findConfigFile, readLocalDocument, standardFileFormats} from '@laoban/config-discovery';
import {yamlFileFormat} from '@laoban/yaml-format';
import {localFileAccess} from '@laoban/filesystem-local';

const root = await findWorkspaceRoot(localFileAccess, process.cwd());
const config = await findConfigFile(localFileAccess, process.cwd());
// Both results use ErrorsOr, not thrown expected errors.
const formats = standardFileFormats(yamlFileFormat); // composition root only
if ("value" in config) await readLocalDocument(localFileAccess.paths,localFileAccess.readBytes, config.value, formats);
```

Run source tests:

```sh
pnpm --filter '@laoban/config-discovery' test
```

## Recursive acquisition and composition

The pipeline uses the generic [graph discovery](../../utils/graph/README.md) port:

1. `discoverConfiguration(files, root)` reads each canonical path once, preserves authored data and ordered references, permits cycles for raw inspection, and warns only on repeated references within a parent list (not ordinary diamonds).
2. `canonicaliseConfiguration(graph, syntax, functions)` independently validates all acquired fragments and checks the DAG invariant. Ancestors precede descendants in depth-first authored order. Shared ancestors appear once. Canonical scripts remain partial; `properties` and calculated `variables` must be objects. Other fields are retained, not blindly merged.
3. `selectContributions(dictionary, canonical)` evaluates each compiled `inheritedBy` against the same dictionary, including the root. Exclusion never prunes ancestors or mutates the dictionary. Runtime failures accumulate; false is an intentional exclusion.
4. `mergeContributions(selection)` folds typed scripts in dependency order. `resolveSelectedScripts(syntax, selection)` validates complete scripts, assigns numeric step IDs and checks step prerequisites. Script references are not expanded yet.

Parents are relative to the **declaring** source; extensionless references receive `.yaml`. Explicit extensions are preserved. Local identity uses canonical paths with symlinks resolved; on Windows identities are lowercased (normal case-insensitive filesystem policy). Hard links are not compared by inode. URL acquisition is not supported. A missing nearest root never falls through to an ancestor.

```yaml
# .laoban/laoban.yaml
parents:
  - common
  - languages/typescript
```

```yaml
# .laoban/languages/typescript.yaml
parents: [../common]
inheritedBy:
  value: '${language}'
  equals: typescript
scripts:
  compile:
    script: pnpm run build
```

The CLI provides `config tree` and `config view --stage fragments|canonical|merged|effective`. For example, create a `context.yaml` with `language: typescript` and run:

```sh
pnpm run laoban config view --stage effective --context context.yaml --json
```

Explicit context is an object, not the automatically constructed module dictionary. Merged and effective views expose ordered decisions and the scripts map. Canonical/raw views expose reference topology, authored/canonical values, and (canonical only) precedence order. Tree reduction is a projection, never a modification of the acquired graph. The separate [module knowledge](../modules/README.md#module-knowledge) pipeline consumes ordered contributions with actual module dictionaries; metadata-only discovery stays independent.

See [script configuration](../scripts/README.md) for authoring, merge laws, and resolution; see [CLI](../../cli/README.md) for flags.

## Adding a structured format

Implement `StructuredFileFormat` (parse bytes into a JSON-compatible document; serialise a document into bytes, both returning ErrorsOr). The standard registry accepts the YAML implementation as an argument. The composition root supplies the codec from `@laoban/yaml-format`; configuration discovery has no dependency on the adapter. The CLI supplies one registry to configuration acquisition, template validation, generation, runtime settings, and version-file reads and writes. A registered name is also its case-insensitive file extension for configuration acquisition. Callers can replace any codec at composition time. Inspection commands use the registered YAML codec for human-readable structured views; JSON and fixed report/protocol encodings retain their existing formatting.
