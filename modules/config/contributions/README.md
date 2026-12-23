# laoban-config-discovery

Workspace-root identification and authored document acquisition. This first phase ports the Haskell local discovery/decoding contract. Configuration parent traversal and canonical/merged/effective views are intentionally deferred.

## Ports and acquisition

`LocalFileAccess` supplies canonical path resolution, target inspection and byte reads. The local adapter composes `laoban-filesystem/local`; the policy can be tested with memory implementations. `findWorkspaceRoot` identifies the nearest enclosing `.laoban` directory, even if its `laoban.yaml` is missing. It checks that the starting directory exists and is a directory; it never searches upwards from an invalid path or changes the current working directory.

`findConfigFile` additionally requires `.laoban/laoban.yaml` in that nearest workspace. It does not fall back to an ancestor with complete configuration.

`readLocalDocument` uses the injected binary reader and `decodeDocument`. JSON is parsed strictly for a case-insensitive `.json` extension, YAML otherwise. YAML is limited to one strict document with string keys, no duplicate keys, finite JSON-compatible values and no cyclic aliases. Unknown YAML tags and parser warnings are treated as errors, and alias expansion is bounded. Invalid UTF-8, read errors and malformed documents produce contextual `ErrorsOr` results. Raw authored values (including null, false and unknown fields) are retained.

```typescript
import {findWorkspaceRoot, findConfigFile, readLocalDocument} from 'laoban-config-discovery';
import {localFileAccess} from 'laoban-config-discovery/local';

const root = await findWorkspaceRoot(localFileAccess, process.cwd());
const config = await findConfigFile(localFileAccess, process.cwd());
// Both results use ErrorsOr, not thrown expected errors.
```

Run tests after building:

```sh
pnpm --filter laoban-config-discovery test
```
