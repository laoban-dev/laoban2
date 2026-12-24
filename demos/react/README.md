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
