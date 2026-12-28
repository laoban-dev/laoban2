# @laoban/node-execution

Node.js adapters for [@laoban/execution](../execution/README.md). The
composition root supplies the native shell runner, filesystem access and
executor registry. The existing npm preparation and publication executors
implement the same `Executor` port. Manifest transformation, file operation
policy and dispatch remain in the behaviour package.

```typescript
import {nativeExecutors, nativeFileAccess} from '@laoban/node-execution'
import {nativePathOperations, inspectLocalPath, inspectLocalTarget, readLocalDirectoryEntries} from '@laoban/filesystem-local'
const files = nativeFileAccess(nativePathOperations, inspectLocalPath, readLocalDirectoryEntries)
const executors = nativeExecutors(files, inspectLocalTarget)
```

The adapter uses the native shell, streams and filesystem. It retains the
existing token redaction and temporary-file cleanup. Publication failures identify
the credential acquisition, prepared manifest, registry lookup or upload operation
that failed; package identity and the safe underlying cause are included when
available. Credential acquisition and manifest parsing do not echo secret-bearing
exception text. The tests exercise real
local filesystem operations, native processes and npm manifest preparation.

Native workspace selection discovery uses a bounded, read-only `pnpm -r list --depth -1 --json` probe only in a pnpm workspace. It returns normalized project-relative directory membership or no inventory on failure. The host probe disables automatic package-manager downloads/pinning and does not run project scripts. The planner is independent of this protocol.
