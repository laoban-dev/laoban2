# React demo

Requires Node 24 and pnpm. From the initialised directory:

```powershell
laoban admin update --dry-run
laoban admin update
laoban check --build
pnpm --dir modules/web dev
```

The template owns package.json, tsconfig.json, index.html and pnpm-workspace.yaml. These managed files are absent after init; update creates them. React source
and the Node test are authored separately. Compile and test opt into the
project’s `initEnvironment`, which installs dependencies in `modules/web`
once per invocation. This demo uses ordinary Vite and
TypeScript commands and has no dependency on Laoban's implementation.

The managed pnpm-workspace.yaml explicitly disables the esbuild install script
and sets the publication tag from the releaseTag variable. The development
package.json has no release-specific tag; preparation derives the tag in
dist/package.json.
Vite uses esbuild's platform-specific optional dependency; no build-script
approval prompt is necessary with pnpm 11.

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
