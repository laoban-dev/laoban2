# React demo

Requires Node 24 and pnpm. From the initialised directory:

```powershell
laoban update --dry-run
laoban update
pnpm --dir modules/web install --frozen-lockfile
laoban check --build
pnpm --dir modules/web dev
```

The template owns package.json, tsconfig.json, index.html and pnpm-workspace.yaml. These managed files are absent after init; update creates them. React source
and the Node test are authored separately. This demo uses ordinary Vite and
TypeScript commands and has no dependency on Laoban's implementation.

The managed pnpm-workspace.yaml explicitly disables the esbuild install script.
Vite uses esbuild's platform-specific optional dependency; no build-script
approval prompt is necessary with pnpm 11.

## Publishing

The language-specific `publish` script is available, but this example is
private and publication is disabled by default. To opt in for a real package,
choose a package name you are authorised to publish, set a suitable version,
and add to its module metadata:

```yaml
publish: true
contributions:
  package.json:
    private: false
```

Run `laoban update --set-version 0.1.0`, then `laoban preparePublish` to
inspect the release manifest in dist/package.json. `laoban publish --dry-run`
previews publication. The development package stays at 0.0.0. The generated
`.env` has an empty NPM_TOKEN placeholder and is ignored by Git; actual
environment variables take precedence. No credentials are necessary for
ordinary development. Real publication is explicit.
