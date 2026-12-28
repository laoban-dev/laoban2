# @laoban/filesystem

Native filesystem observations without application policy. The root entry point contains the portable contracts; `@laoban/filesystem-local` contains the Node adapters.

```ts
import { readLocalDirectoryEntries, readLocalTextFile } from '@laoban/filesystem-local'
console.log(await readLocalDirectoryEntries('.'))
console.log(await readLocalTextFile('.gitignore'))
```

Directory entries are sorted immediate children (including hidden names): regular files, directories, symbolic links, or other entries. Consumers decide whether to traverse them. Text and binary readers preserve their different contracts. `inspectLocalPath` returns undefined only for a missing path; other errors propagate. Link inspection uses lstat, not stat. The optional `InspectFileRevision`
port supplies an opaque revision of an ordinary file for disposable reader
memoisation; missing or non-ordinary files have no revision.

`renameLocalFile` retries transient Windows rename errors (EPERM, EACCES, EBUSY) with bounded backoff. All other errors propagate immediately. It never deletes a destination to make a rename succeed. The injectable `createLocalRename` factory allows deterministic fault tests.

The named `PathOperations` port carries the existing host path operations. The Node adapter supplies `nativePathOperations`; behaviour modules receive the port through their existing file or execution services.

Injected reader functions allow behaviour tests without physical filesystems. The native adapter converts paths at the boundary; consumers need not know Node's filesystem API.

Tests: `pnpm --filter '@laoban/filesystem' --filter '@laoban/filesystem-local' test`. Link tests explicitly skip if the host cannot create links.
