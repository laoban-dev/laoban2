# Laoban engineering workbench

Express and React are delivery adapters. The CLI composition root injects a
typed project overview, worker, session, delivery, release and health inspection queries and Git observation. The metadata operation lives
in module-discovery and is also used by the version command. The browser never
accesses the project filesystem or invokes the CLI; the HTTP adapter exposes
only the explicit asset routes and read-only API routes. Unknown Git is not clean.
The remaining navigation pages are deliberately not implemented yet.

## Overview

The health grid requests the existing project, deliveries and worker APIs
on demand and presents their observations rather than inventing a new
attention or availability policy. Outstanding actions count the CLI's
non-ignored action groups; enabled threads count the existing active state,
not evidence of live development. Worker availability uses the same
scheduler predicate and live pool as the CLI. Each indicator links to its
relevant detailed view, including the existing Releases page. The separate
Quality page is populated by the quality delivery.

`GET /api/health` projects the latest single recorded workspace
`qualityCheck` sample using the selection/revision evidence shared with
`admin metrics --compare`, and the existing `release changes` comparison
(count of committed changes and baseline alternatives only). No quality
measurement is run, no report is created and no publication is inferred.
These independent observations can be unavailable separately. The dashboard
labels dirty/moved/different revisions, historical quality checks and
incomplete/ambiguous local ancestry instead of presenting them as current
verified evidence. The recorded quality check links to its exact session.

Project metadata is collapsed by default; full commit messages are on Git.
Refresh is manual for this increment, not automatic polling of expensive
Git/release history. Current activity, task recency, component metrics and
historical trends are separate dashboard increments.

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

## Tasks, Patches and Git

`GET /api/deliveries` acquires one snapshot of the existing patch attention
planner for the selected project. The command-patch application operation
shares the task and patch JSON projections with CLI status commands.
The GUI receives these through its injected input contract, not through a
runtime CLI dependency or subprocess. The planner uses the existing project
configuration, inbox, Git ancestry, delivery sessions and verification
evidence; no new history store or status rules are introduced.

Tasks shows all known tasks (closed tasks without outstanding work are hidden
until requested) and the same next actions as task status, with exact task
details. Patches shows outstanding/ignored actions, receipt evidence, resolution
links, recovery proofs and recorded sessions. Git combines the existing
working-tree observation with the planner's reachable commit history; the
observed HEAD is labelled separately because the project overview and planner
are separate observations. Commit details include recorded verification observations and full original messages,
including reserved delivery, supersession and resolution trailers when present.
Ordinary commits have no delivery identity. Missing commits or sessions are
not inferred from filenames or patch numbers. A shallow or incomplete history
only shows the commits actually observed.

Use the header Refresh for a new inspection; the delivery scan is not
automatically repeated every five seconds. Links use exact task, revision
and session identities, so a recorded session need not be in the current
session list to open its evidence. The GUI cannot perform any lifecycle,
intake, verification, resolution or Git operation. The same read-only
applicability checks as CLI status may use disposable Git objects/temporary
files; existing disposable history caches may be refreshed. The API is
unavailable if the selected project has no usable Git HEAD or patch
configuration; other workbench views remain independent.

## Releases

The composition root supplies the same `acquireReleaseHistory` operation
and retained-session acquisition as the release CLI. No GUI ancestry or
provenance inference is performed. Routes are read-only:

- `GET /api/releases`: local version tags and HEAD reachability.
- `GET /api/releases/changes?since=<version>`: committed changes at HEAD
  since an explicit ancestral release (automatic nearest ancestor if omitted).
- `GET /api/releases/show/<version>`: changes introduced by a tagged release.
- `GET /api/releases/patch/<number>`: all matching commits and containing
  releases, including earliest ancestral tags.

The view distinguishes incomplete history, dirty working trees, ambiguous
baselines, missing delivery identities and session-recovered provenance.
Commit messages are retained verbatim as returned by the CLI; ordinary Git
commits are included. Follow exact task, Git and recovered session links;
patch numbers link to the release membership lookup. Off-branch commit
messages remain visible here even when the HEAD-only Git view cannot show them.

Comparison responses also include the existing local Markdown notes file
for the tagged or configured intended version, if present. The path is
derived using the CLI's release-notes convention, and every path component
must be ordinary (no symlinks). Text is displayed without interpreting HTML.
These are working-tree notes, not historical tagged notes or proof of
publication. No save, prepare, publish, fetch or tag operation is exposed.
Refresh acquires new observations; there is no release history cache.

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
