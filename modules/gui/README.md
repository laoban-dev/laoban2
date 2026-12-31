# Laoban engineering workbench (G1)

Express and React are delivery adapters. The CLI composition root injects a
typed project overview query and Git observation. The metadata operation lives
in module-discovery and is also used by the version command. The browser never
accesses the project filesystem or invokes the CLI; the HTTP adapter exposes
only the explicit asset routes and GET /api/project. Unknown Git is not clean.
The remaining navigation pages are deliberately not implemented yet.

## Development and release

The source package uses esbuild to bundle the React application and its CSS.
Build tooling is loaded lazily, never for ordinary CLI commands or packaged
workbench startup. The build command checks server and browser TypeScript and
creates dist/gui/index.html, app.js and app.css. The ordinary Laoban
publication flow rebases the package files allowlist and includes dist/gui.
Installed layout resolves assets relative to the package entry point.

The source runtime uses Git observations of the GUI implementation checkout,
not the inspected project. Clean cache publication uses a staging directory and
rename; changed, dirty or unavailable source uses an independent directory
released when the server closes. No incomplete build is published. A damaged
cache is not reused; remove it with ordinary cache cleanup. Do not run cache
cleanup while a source workbench is serving its assets.

Run tests from source with `pnpm --filter @laoban/gui test` and build with
`pnpm --filter @laoban/gui build`.
