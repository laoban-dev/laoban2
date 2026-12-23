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

## Inspect the workspace (planned Laoban commands)

```powershell
laoban admin modules
laoban admin components
laoban admin module-graph
laoban admin module-graph -m '^hello$'
laoban admin module-graph --json
laoban admin variables -c '^shared$'
laoban config tree
laoban config view --stage effective --context modules/hello/module.laoban.yaml
```

The project description and component descriptions are in
`.laoban/laoban.yaml` and `.laoban/components.yaml` respectively. Each
module owns its component membership, language and dependency declarations.
The example intentionally has cross-component dependencies: the application
belongs to `example`, while the libraries belong to `shared`.

The common bundle supplies descriptions and the check pipeline; the guarded
TypeScript bundle supplies the compile and test steps under those same
names. Without a matching language context, the merged view is still
inspectable but effective resolution rejects the incomplete scripts.

## Install, build and test with pnpm

```powershell
pnpm install --frozen-lockfile
pnpm run build
pnpm run test
```

The root build delegates to pnpm's recursive build, which builds workspace
dependencies first: utilities, domain, then hello. Each module's build
only compiles that module, and each module's tests exercise its compiled
output. No package is fetched from a registry for these internal links;
`workspace:*` requires the local package.

Once script execution is implemented, after `pnpm install --frozen-lockfile` the configured Laoban scripts will run directly. No separate pnpm workspace build will be needed before `check`:

```powershell
laoban check --plan normalised
laoban check --plan normalised --json
laoban check -w 4 -s
laoban admin status
laoban admin profile
```

The shared compile definition sets `linksOrder: true`. Laoban therefore
orders compile instances by the module links; a dependant's tests wait
for its own successful compile without imposing a global compile/test
barrier. Test alone requires compiled artifacts. Both concrete compile
and test commands record status and profile.

From this demo directory, select the application and its required build
prerequisites with `laoban check -m '^hello$' --plan normalised`. Unrelated
library tests are not added just because their compilation is required.

```powershell
laoban removeArtifacts
laoban check -w 4 -s
laoban run 'file:cat(module.laoban.yaml)' -m '^hello$'
laoban clean --dry-run
```

`removeArtifacts` deletes each selected module's `dist` directory;
`clean` removes operational sessions, logs, status and profile instead.
Review the clean preview before running it without `--dry-run`.

The TypeScript CLI currently supports ZIP only; the inspection and script commands above document the intended demo journeys. To exercise the current CLI from the repository root:

```powershell
pnpm run build
pnpm run laoban zip --directory demos/typescript
```

This archives the enclosing Git working tree. No PowerShell launcher or global Laoban install is required.
