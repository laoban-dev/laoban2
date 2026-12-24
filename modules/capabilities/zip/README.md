# @laoban/zip

Format- and filesystem-independent archive orchestration. A `FileSource` supplies the exact selected paths and reads bytes/modified time. An `ArchiveWriter` consumes those members and returns the published archive path. There is no second selection pass.

`createProjectZip(findRoot, source, writer, directory)` resolves the root and writes there. `archiveProjectFiles(source, writer, root, destination)` supports a separate destination.

The With variants support injected stage decorators for listing, all reads, individual reads, and publication. `observedArchiveWriter` observes successful publication. Failed discovery, selection or reads stop before archive creation, and failures propagate. Members are acquired before writing; this is not streaming a filesystem snapshot.

Tests: `pnpm --filter '@laoban/zip' test`.
