# TypeScript architecture acquisition

The TypeScript adapter translates the authoritative authored module contribution
maps into production and peer dependency facts. The two paths are declared in
`typescriptDependencyFields`; devDependencies and generated package.json are
not consulted. Source selection excludes tests and generated declarations.
The source analyser uses [language-independent source facts](../source-analysis/README.md) and supplies class, implementation inheritance and literal
package import facts, including type imports, exports, require and dynamic
imports with a literal argument. Node built-in imports are identified explicitly.

Node-specific ambient dependencies use the same hexagonal policy. The explicit
`nodeGlobalNames` list covers `process`, `Buffer`, `global`, `__dirname`,
`__filename`, `require`, `module`, `exports`, `setImmediate`, `clearImmediate`
and the ambient `NodeJS` type namespace. General ECMAScript and web-standard
APIs are not included. One fact per name per source file records the first
reference, including direct literal access through `globalThis` or `global`.
The Node-specific `global` alias is itself a dependency when referenced.
A single-file, no-library TypeScript binding pass distinguishes local declarations,
imports, parameters and bindings from ambient dependencies. Comments, strings,
ordinary property names and locally shadowed names are not references. Type-only
references to Node-specific ambient names are included, as are literal object
destructuring declarations from the global receiver.

The analysis deliberately does not resolve computed property names, aliases,
cross-file declarations, or arbitrary dynamic global access. As with imports,
the existing source exclusions apply. Extending the list changes what the
ratchet measures; any baseline increase must be an explicit decision.

The optional `language-conformance` policy checks file names independently of
production syntax analysis. JavaScript variants (.js, .jsx, .mjs, .cjs) in a
TypeScript module, including tests, test support and scripts, are violations.
TypeScript variants (.ts, .tsx, .mts, .cts) and non-code assets are allowed.
Ignored files and directories for dependencies, generated outputs, vendor code
and explicit test fixtures (test/fixtures, tests/fixtures, __tests__/fixtures,
test-support/fixtures, __fixtures__) do not contribute. This is a file-level
measure, not proof that TypeScript files are included in a compiler type check.

This adapter does not determine whether an adapter module has a cohesive
responsibility, resolve path aliases or computed imports, or reconstruct a
generated manifest from template contributions. Such checks can be added
without changing the language-independent policy evaluation.

The adapter loads the TypeScript parser and binder lazily, only when acquiring source facts. Dependency-only inspection and ordinary CLI startup do not load the source analyser.

The original package continues to expose `typescriptSource` for direct source analysis without running architecture policies.
