# @laoban/zip-io

Node adapters for [@laoban/zip](../zip/README.md), using fflate for ZIP compression. `localFiles(enumerate)` injects selection; `zipWriter(clock?)` publishes ZIP files with an injectable UTC clock. The repository root is supplied by composition from `@laoban/node-git`.

ZIPs contain only the supplied regular members, with root-relative forward-slash names and source modification times (DOS timestamps have two-second resolution; dates outside fflate's supported years are clamped). Unsafe paths and duplicates fail. The local reader checks file and ancestor types without claiming protection from concurrent filesystem changes.

Archives are named review-PROJECT-YYYY-MM-DD-NNN.zip, using the maximum existing sequence for the UTC day plus one. The writer prepares complete bytes in a temporary sibling directory, then publishes through a hard link, retrying only an existing-name conflict. This requires a filesystem supporting same-volume hard links (e.g. NTFS). The temporary directory is cleaned after publication or failure. Both the selected file contents and encoded ZIP are held in memory; ZIP64 is not supported.

The CLI composes this adapter with the project walker. The writer does not introduce ZIP-specific selection rules. Ignore previous ZIPs, temporary review directories, and sensitive or local configuration in the project's rules; inspect selection before sharing.

Tests: `pnpm --filter '@laoban/zip-io' test`.

`encodeArchive` provides raw ZIP bytes independently of review archive naming and publication. `decodeArchive` reads small trusted file-only ZIPs, checks member paths, duplicates and declared expanded-size bounds, and returns archive files without writing to disk. It intentionally does not promise arbitrary/untrusted ZIP extraction or timestamp recovery; the init adapter checks packaged digests and validates portable installation paths separately.
