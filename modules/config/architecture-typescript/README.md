# TypeScript architecture acquisition

The TypeScript adapter translates the authoritative authored module contribution
maps into production and peer dependency facts. The two paths are declared in
`typescriptDependencyFields`; devDependencies and generated package.json are
not consulted. Source selection excludes tests and generated declarations.
TypeScript's syntax tree supplies class, implementation inheritance and literal
package import facts, including type imports, exports, require and dynamic
imports with a literal argument. Node built-in imports are identified explicitly.

This adapter does not determine whether an adapter module has a cohesive
responsibility, resolve path aliases or computed imports, or reconstruct a
generated manifest from template contributions. Such checks can be added
without changing the language-independent policy evaluation.
