# @laoban/init

Ports the Haskell initialisation design: a named `DemoSource` acquires archive files, `planInstallation` is pure and validates names before any writes, and `install` performs complete preflight using an injected destination port. ErrorsOr transports failures. The installer only copies file bytes; it does not create Git repositories, install dependencies, evaluate templates, launch code or use the network.

## Build-time catalogue

The authored projects are in repository-root `demos/`: standard, typescript,
java and react. Add another ordinary directory with a portable lowercase name
to add a demo. They are actual projects, not a second copy of template text
in TypeScript. No CLI registration is required: the live and packaged sources
discover names automatically, and `init --list` displays them.

To create another demo, copy an existing demo into a new named directory, edit
its `.laoban/laoban.yaml`, modules, and templates, and keep authored template
files with `/.laoban/templates/**` in its `.laobanKeep` (or the corresponding
rule for a different hidden template path). Test it without modifying the demo:

```powershell
pnpm laoban init --demo-root demos --list
pnpm laoban init --demo-root demos --demo my-demo --directory examples
pnpm laoban admin update --directory examples/my-demo --dry-run
pnpm laoban admin update --directory examples/my-demo
pnpm laoban admin update --directory examples/my-demo --dry-run
```

The last preview should be unchanged. The template input and generated output
are both copied by init, so existing demos are immediately inspectable.
Compile/test run only when separately requested; the new project owns its
templates and can edit them without affecting any other initialised project.

```powershell
pnpm run build
pnpm run laoban init --list
pnpm run laoban init --all --directory examples
pnpm run laoban init --demo typescript --directory examples
```

After compiling the packages, the build runs `../../../.laoban/tools/package-demos.mjs`. It uses the existing directory walker, ZIP acquisition adapter, validated installer plan and ZIP encoder. It produces reproducible file-only ZIPs with fixed member timestamps in `dist/demos/`, plus `index.json` containing catalogue names and archive SHA-256 digests. Rebuilding replaces the generated catalogue, including after all dist directories are removed. The node-init adapter owns demo packaging; the packaging command uses the same development exports and ts-node loader as the CLI and tests, so a filtered build does not require compiled dependency files. The generated catalogue still goes into dist/demos for the compiled runtime. The catalogue packer leaves unchanged archives in place. Raw `tsc -p tsconfig.json` builds code only; use `pnpm --filter '@laoban/node-init...' run build` or the root build command to package assets.

The compiled runtime locates the generated catalogue relative to its own compiled module, not the current directory or the repository source. The development source runtime selects the live repository demo directory instead. The catalogue packer is also exercised by source tests using a temporary destination outside the repository. It checks the digest before decoding. These are trusted build artefacts, not arbitrary user-supplied ZIPs; the digest detects mismatched/corrupt artefacts, not malicious replacement of the entire catalogue. The installer validates decoded paths independently.

`--demo-root DIRECTORY` uses the live directory source, allowing developers to edit a demo and immediately install it without repackaging. Both sources obey the same plan/installer contract. The directory walker honours Git ignores and explicit `.laobanKeep` rules: authored config and its example are included, while the machine-local config and session/operational evidence are excluded. All built-in demos keep `.laoban/components.yaml`, `.laoban/debt-types.yaml` and `.laoban/debt.yaml` when authored, so subsequent review archives preserve qualitative debt and its vocabulary.

Every built-in demo also includes `.laoban/AI_DELIVERY.md`, the AI change delivery instructions, and its keep rule so future review ZIPs retain the instructions. Keep the demo copies identical to the repository guide.

## Installation guarantees

- Require `.laoban/laoban.yaml`; reject traversal, absolute paths, Git metadata, control characters, Windows device names, trailing dots/spaces, duplicate paths, ambiguous case, and file/directory clashes.
- The CLI resolves the target as parent/name. Parent defaults to the current directory and may be absolute, relative, existing or missing; name defaults to the selected demo (TypeScript by default). An explicit name of `.` uses the parent itself.
- `--all` plans every catalogue demo under its own named child; all inputs and all destinations are validated before mutation.
- Preflight every directory and file before mutation. Reject links, special entries and ordinary-file/directory conflicts.
- Existing ordinary directories are reusable. Existing files are rejected by default; `--force` replaces only matching ordinary files, using sibling temporary files and rename. Unrelated files are unaffected.
- Installation assumes a stable filesystem during preflight/writes. A write error can leave a partial installation; no rollback, empty directories, permissions or timestamp preservation is promised.
- `--list` is read-only. `--nuke` requires both `--force` and explicit `--directory`. It clears all entries (including hidden files, ignored artifacts and Git metadata) in each selected target, retains the target directory, and reinstalls the validated demo. `--all` clears only the selected demo children; unrelated siblings are never removed.
- Nuke refuses filesystem roots, home or its ancestors, source catalogue overlap in either direction, linked/aliased targets and ancestors, and special entries. Nested links are unlinked rather than followed. Every source and deletion tree is preflighted before the first deletion. No rollback or protection against concurrent filesystem mutation is promised.
- Managed demo outputs are deliberately absent: run `laoban admin update` to generate them before installing dependencies or building.

The packaged TypeScript example uses pnpm and contains actual modules and tests. The supplied `config.example.yaml` is optional; Laoban automatically uses the available CPU count without an override.

## Tests

Adapted from Haskell InitSpec: name/path matrices, late conflict preflight with memory and native destinations, default/force, link refusal, directory filtering and live edits. Additional coverage compares generated ZIP members against live template bytes, rejects corrupt packages, and drives the real CLI.

```powershell
pnpm --filter '@laoban/init' test
pnpm --filter '@laoban/node-init' test
pnpm --filter '@laoban/cli' test
```
