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
existing token redaction and temporary-file cleanup. The tests exercise real
local filesystem operations, native processes and npm manifest preparation.
