# Source analysis

Language-independent source contracts and acquisition. The caller injects a
`SourceFiles` port; discovery groups distinct paths by their nearest enclosing
module in sorted order. Unowned paths are not analysed. Each owned path carries
both its workspace-relative and module-relative identity.

A consumer chooses eligible files via its language adapter and calls
`readSourceFacts` with any typed source analyser. The read and analysis are
separate fallible operations: a failed read cannot invoke the analyser.
Expected boundary exceptions are translated to contextual ErrorsOr diagnostics;
warnings survive composition. Discovery and per-file results leave the caller
free to preserve successful evidence when another file fails.

No architectural policies, metric settings, filesystem or compiler dependencies
are needed. Architecture remains responsible for selecting its files, acquiring
declared dependencies and interpreting facts. Its public source contracts are
re-exported for compatibility.
