# @laoban/directory-walker

Reusable file selection, independent of ZIP and project discovery. The walker composes an injected directory reader, a strategy, and a file selector. All returned paths are root-relative with forward slashes (including on Windows); native readers join their root to the relative components.

```ts
import { allFiles, matchingFileName, matchingPattern } from '@laoban/directory-walker'
import { createLocalWalker } from '@laoban/directory-walker-local'
import { readLocalDirectoryEntries, readLocalTextFile } from '@laoban/filesystem-local'
const {walkAllFiles, walkGitFiles, walkProjectFiles} = createLocalWalker(readLocalDirectoryEntries, readLocalTextFile)

await walkAllFiles(allFiles, '.')
await walkGitFiles(matchingFileName('module.laoban.yaml'), '.')
await walkProjectFiles(matchingPattern('**/*.ts'), '.')
```

## Rules

| Source | Ordinary patterns | Negated patterns |
|---|---|---|
| .gitignore | Ignore | Keep (subject to Git parent pruning) |
| .laobanIgnore | Ignore | Keep |
| .laobanKeep | Keep | Ignore |

Within one source, later matching rules win; child rules are scoped to their subtrees. Laoban keep rules outrank Laoban ignore rules, which outrank Git rules. Project overrides on a directory also apply to its descendants. Unlike Git negation, an already-discovered project inclusion may cause traversal of an ignored parent, keeping only the desired paths. Rule files in directories that remain pruned are not discovered.

For instance, if .gitignore contains `generated/`, a root .laobanKeep containing `/generated/review.txt` keeps that file without keeping generated/private.txt. A basename keep such as `*.md` can require visiting many otherwise ignored directories; prefer narrowly anchored paths for large projects.

**.gitkeep has no special Git semantics.** It is a regular file, conventionally used to track an otherwise empty directory; it does not reinclude a file or directory. Use .laobanKeep for Laoban-specific reinclusion.

Both filtered modes omit Git metadata. Project defaults (low-priority Git rules) exclude node_modules, .stack-work, dist-newstyle, .idea and operational .laoban data (local config, workers, sessions, status, profiles, results, quality, cache, state, history lock, metrics results and generated handover evidence). Authored .laoban configuration, bundles, templates and reporters are included by default; ordinary project overrides still apply. The reserved `.laoban/state/` subtree is never project source, even with an explicit keep override. Rule files themselves are ordinary selectable files. Links and other nonregular entries are not walked.

## Matching

The pure matcher handles anchoring, directory-only rules, negation, escaped special characters and trailing spaces, CRLF/BOM, single stars, whole-component globstars, question marks, character ranges, negated classes, and ASCII POSIX character classes. Wildcards match UTF-8 bytes as Git does. Dynamic programming avoids exponential wildcard backtracking.

Git-only mode does not consult the Git index, global configuration or .git/info/exclude. Matching is case-sensitive regardless of host settings. This is a Git-style matcher tested against representative Git cases, not a claim of exhaustive equivalence to every Git wildmatch implementation or a security boundary. Non-UTF-8 filesystem names are outside the supported input model.

## Composition

The pure entry point exports `walkDirectory(read, strategy, selector, initialRules)`. The strategy receives the inherited rules, directory-relative path and immediate contents; returns the selected file names, child directories and rules for descent. Selectors never prune directories. `observeDirectoryStrategy` decorates a strategy without changing its decisions or performing further reads.

Local wrappers provide canonical-root Node readers and the standard policies. A read failure rejects rather than silently skipping a subtree. Selection is not an atomic snapshot.

Tests: `pnpm --filter '@laoban/directory-walker' test`.

## Empty directory selection

`findEmptyDirectories(read, strategy, initialRules)` uses the typed entry
reader and the existing strategy to return portable paths of the highest
removable non-root directories. A directory with only hidden entries and
removable visible children qualifies; visible files, links, special entries,
pruned directories (including hidden ones), and nested .git/.laoban markers
retain their containing branch. Hidden directories are not traversed as
selection candidates. The function does not delete anything; callers must
preflight the actual removal tree, including hidden contents, before applying
a plan. See [cleanup CLI](../../cli/README.md#empty-directory-cleanup).
