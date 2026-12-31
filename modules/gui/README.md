# Laoban engineering workbench (G1–G3)

Express and React are delivery adapters. The CLI composition root injects a
typed project overview, worker and session inspection queries and Git observation. The metadata operation lives
in module-discovery and is also used by the version command. The browser never
accesses the project filesystem or invokes the CLI; the HTTP adapter exposes
only the explicit asset routes and read-only API routes. Unknown Git is not clean.
The remaining navigation pages are deliberately not implemented yet.

## Workers

`GET /api/workers` reports a fresh pool observation using the same runtime
settings, pool discovery, expiry classification, capacity and job evidence as
the CLI. Unlike the CLI list command, it never creates directories or cleans
up expired registrations. Expired rows are evidence only, not available
workers. An unavailable job or validation stage is not a claim of failure.
The selected project's runtime settings and pool default are reread on refresh.

`GET /api/workers/:id/log?jcl=<id>` reads the selected registration's accepted
script console. Omitting the JCL selects the advertised job or latest accepted
script job for that registration. IDs and ownership are validated against the
existing records; no arbitrary paths are accepted. The browser pins a selected
console, displays text (not HTML), and polls only while its view is open.
The tail is bounded to 64 KiB; use the CLI for complete replay/follow.
No worker management or execution operations are exposed.

## Sessions

`GET /api/sessions?last=50&status=failed` uses the same history projection,
filtering and ordering as `laoban admin sessions`. The page offers a window of
10, 50, 100 or 200 matching sessions and a text filter within that window.
The status filter applies before the limit. Saved Git observations are used
instead of querying current HEAD.

`GET /api/sessions/:id` inspects one exact session: root and child invocation
outcomes, workspace elapsed observations (using the existing timeline
aggregation), individual recorded status/profile identities, optional recent
root events, instance log inventory and failure report availability.
No timing is inferred from the current module graph. An active marker does
not establish process liveness, and a timed-out session is not a failed
execution. The existing history snapshot is a disposable cache; no session
evidence is modified. The list and incomplete detail refresh every five seconds.

`GET /api/sessions/:id/log?path=logs/...` accepts only validated
session-relative instance log paths; every directory and file is checked
using the same ordinary-entry rules as CLI replay. The failure route
(`GET /api/sessions/:id/failure`) uses only the recorded report paths.
Both return bounded text tails, never arbitrary file paths or HTML.
Complete logs and reports remain available through `laoban admin log`.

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
