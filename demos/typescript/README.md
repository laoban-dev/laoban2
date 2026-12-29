# Laoban TypeScript demo

An ordinary standalone pnpm workspace with three real TypeScript modules.
Initialisation only writes files; it does not install dependencies or run code.

```text
hello (example)
  +--> domain (shared)
  |      |
  |      v
  +--> utilities (shared)
```

Arrows point from a dependent to its prerequisite. Both libraries export
compiled JavaScript and TypeScript declarations. The application imports
both libraries using their workspace package names; the domain library
imports the utilities library. The `links` in each `module.laoban.yaml`
match its internal pnpm dependencies. All three modules declare `demo: true`.

## Inspect the workspace

```powershell
laoban admin modules
laoban admin components
laoban admin module-graph
laoban admin module-graph -m '^@demo/hello$'
laoban admin module-graph --json
laoban admin variables -c '^shared$'
laoban config tree
laoban config view --stage effective --context modules/hello/module.laoban.yaml
```

The project description and component descriptions are in
`.laoban/laoban.yaml` and `.laoban/components.yaml` respectively. Each
module owns its component membership, template and dependency declarations.

The templates live in `.laoban/templates`. Run `laoban admin update --dry-run`
then `laoban admin update` to generate the managed package.json, tsconfig.json and root pnpm-workspace.yaml
from the templates and module metadata. They are intentionally absent after init. Source and tests are not managed.
The example intentionally has cross-component dependencies: the application
belongs to `example`, while the libraries belong to `shared`.

The common bundle supplies descriptions and the check pipeline; the guarded
TypeScript bundle supplies the compile and test steps under those same
names. Without a matching language context, the merged view is still
inspectable but effective resolution rejects the incomplete scripts.

## Install, build and test with pnpm

```powershell
laoban admin update
pnpm install --frozen-lockfile
pnpm -r run build
pnpm -r run test
```

pnpm's recursive build builds workspace dependencies first: utilities, domain, then hello. Each module's build
only compiles that module, and each module's tests exercise its compiled
output. No package is fetched from a registry for these internal links;
`workspace:*` requires the local package.

The configured Laoban compile and test scripts declare `requiresInit: true`: they run the project’s `initEnvironment` (`pnpm install`) once per invocation, including when composed by check. No separate pnpm workspace build will be needed before `check`:

```powershell
laoban check --plan normalised
laoban check --plan normalised --json
laoban check -w 4 -s
```

The TypeScript bundle uses native recursive pnpm build and test commands
with the same directory filters for a subset: one invocation for each
workspace command. Full validation omits filters; empty validation skips both. pnpm owns package ordering. Check runs compile then
test; test alone requires compiled artifacts. Completed concrete commands
capture session logs in the workspace. Commands with `status: true` also
record durable workspace status and profile observations. Inspect them using
`laoban admin status` and `laoban admin profile`.

`laoban check --make` (default) compiles and tests changed modules and their transitive consumers.
Unchanged prerequisites are excluded; use build mode when their artifacts are missing. `laoban check --build` compiles and tests all selected modules.
If Git has no usable baseline, make validates the full selection. For example,
`laoban check --build -m '^@demo/hello$' --plan normalised` compiles and tests just
hello; its dependencies must already be available. Module-scoped removal retains
ordinary module selection.

```powershell
laoban removeArtifacts
laoban check -w 4 -s
laoban run 'file:cat(module.laoban.yaml)' -m '^@demo/hello$'
```

`removeArtifacts` deletes each selected module's `dist` directory.

During Laoban development, use the source-based launcher from the Laoban repository root rather than an installed executable:

```powershell
pnpm run laoban init --demo typescript --directory examples
pnpm laoban admin update --directory examples/typescript
pnpm --dir examples/typescript install --frozen-lockfile
pnpm run laoban check --directory examples/typescript
```

No PowerShell launcher or global Laoban install is required.

Both `bundles/node-test` and `bundles/jest` are imported. The project
defaults to `properties.testRunner: node`. Set top-level `testRunner: jest`
in a module's `module.laoban.yaml` to override it; use a Jest package test
script and install Jest in that workspace. Node 24.7+ tracks successful
tests in the ignored per-module `.node-test-state.json`; normal make/build
resets that state, while `--failing` uses it to rerun failed tests. Jest
uses its own failure cache. Both use the same result collector.

## Publishing

The language-specific `publish` script is available, but this example is
private and explicitly marked `publish: false`. To opt in for a real package,
choose a package name you are authorised to publish, set a suitable version,
and add to its module metadata:

```yaml
publish: true
contributions:
  package.json:
    private: false
```

Run `laoban admin update --set-version 0.1.0`, then `laoban preparePublish --build` to
inspect the release manifest in dist/package.json. `laoban publish --dry-run`
previews publication. The development package stays at 0.0.0. The generated
`.env` has an empty NPM_TOKEN placeholder and is ignored by Git; actual
environment variables take precedence. No credentials are necessary for
ordinary development. Real publication is explicit.

The private workspace root package.json is managed by the workspace template;
its version follows .laoban/version.yaml. The managed pnpm-workspace.yaml
uses the releaseTag variable; prepared dist/package.json files derive the same
tag from the release version. Initialise without managed manifests, then run
update to create them. Module development manifests stay at 0.0.0 without
a version-specific publication tag across bumps.


### Release workflow

The shared common bundle owns Git preflight, commit, push, annotated version
tag and tag push. This demo's language bundle supplies preparation (update,
install, full compile/test, manifest generation), upload and cleanup (remove
dist). Before releasing, initialise a **separate** Git repository at the demo
root with an origin remote, choose real package names/registry permissions
and opt the intended packages into publication as described above.
Review `git status`: `laoban publish` stages all non-ignored changes.
`laoban publish --dry-run` previews the lifecycle; `laoban preparePublish
--build --dry-run`, `laoban publishPackages --build --dry-run` and
`laoban verifyPublish --build --dry-run` show the
language-specific plans. No Git or registry commands run during previews.
Publication normally defaults to true; example modules explicitly set
`publish: false` and are private.

Run `laoban verifyPublish` independently after allowing time for npmjs registry
propagation (for example, five or ten minutes). It checks every publish-enabled
exact version without changing Git or publishing anything. Verification is not
a prerequisite for tagging or cleanup.
