# @laoban/execution

An executor knows only its absolute working directory, command body and byte-output sink. It does not know about modules, templates or graphs. The acquired result distinguishes a process exit (including nonzero codes) from a completed file operation. ErrorsOr represents infrastructure errors and warnings; the caller decides failure and blocking policy.

`createExecutorRegistry` derives the supported authoring syntax from registered executor names. `dispatch` looks up the canonical executor identity; adding an executor only requires registration. `shellExecutor` and `fileExecutor` use injected ports; `@laoban/node-execution` provides native adapters. The pure `publicationManifest` transformation remains in this module.

Shell commands run through the host shell with child cwd and closed stdin. Both output channels are streamed as bytes; the parent cwd is unchanged. Authored shell commands are intentional shell commands, not escaped arguments. Detached processes retaining output pipes are unsupported.

## Portable file operations

| Command | Behaviour |
| --- | --- |
| `file:pwd` | Print working directory. |
| `file:listDir(.)` | Immediate child names, sorted; argument optional. |
| `file:mkDir(out/nested)` | Create missing directories; existing directory succeeds. |
| `file:rmDir(dist)` | Recursively remove a directory; missing directory succeeds. |
| `file:rmFile(out.txt)` or `file:rm(out.txt)` | Remove ordinary file; missing file succeeds. |
| `file:cat(out.txt)` | Stream bytes. |
| `file:tail(out.txt,20)` | Stream last 20 lines, default 10. |
| `file:copyFile(source.txt,out.txt)` | Copy to a new destination with existing parent. |

Arguments are comma-separated within parentheses; whole single/double quoted arguments support doubled quotes. Backslashes are literal. No shell expansion or globbing. File ops are registered in a map and can be extended.

Mutating destinations must be relative and below cwd. Traversal, absolute paths, drive-relative paths, reserved Windows names and symlink components are rejected. `copyFile` may read outside the directory but refuses existing destinations. `rmDir` preflights the tree, removes internal links without following them, and refuses special entries. Native tail scans backwards in bounded chunks and streams the suffix. Successful mutations are silent.

These are build operations, not a security sandbox: concurrent filesystem mutation can invalidate checks, and IO failure can leave partial changes.

```sh
pnpm --filter '@laoban/execution' test
```

Output sinks may return a promise. Native shell drains both output pipes concurrently, serialises sink calls and awaits publication, keeping pending chunks bounded by stream buffering. File reads await each sink call too. Executors must await sink publication and not dispatch further output after return. The session recorder handles recording errors separately from command exit status.

### npm publication preparation

`npm-prepare:<version>` generates an independent dist/package.json after
compilation, validates concrete entry points, and copies ordinary module
README/licence files. It does not change the source manifest, publish, or read
credentials. A pure manifest transformation rebases dist-relative paths,
removes development exports and scripts, and materialises workspace:*,
workspace:^ and workspace:~ using the coordinated SemVer release version.
It also defaults the artifact's publishConfig.tag to next for prereleases and
latest for stable releases, preserving an explicitly configured tag.
An explicit dist allowlist is required; unsupported workspace ranges, private
packages, missing output and unsafe paths fail. Native pnpm packs the prepared
directory with publishConfig.directory: dist and linkDirectory: false.
`npm-publish` retains optional token handling and native pnpm publication.
Its workspace validation checks Git once; module publication checks the exact
prepared version in npm and skips versions already present.
