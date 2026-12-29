# @laoban/runtime-config

Optional machine-local runtime configuration at the invocation workspace root, `.laoban/config.yaml`:

```yaml
localWorkers: 20
pnpmWorkspaceConcurrency: 8
nodeTestConcurrency: 2
isolatedNodeTestConcurrency: 10
```

All are optional positive safe integers. `localWorkers` defaults to the
available logical CPU count (Node's `os.availableParallelism()`); the other
settings default to absent, preserving the native tool defaults and
any native pnpm configuration. Legacy `local: {workers: 6}` is supported;
do not specify it together with `localWorkers`. Invalid counts, unknown
fields, malformed documents and nonordinary files are errors.

The caller supplies its canonical workspace root, existing LocalFileAccess
port and default worker count. The Node execution adapter provides the host CPU count; the runtime configuration parser never reads the host. Load exactly one optional file, never ancestors or child workspace
runtime files. The CLI validates the file even with a worker override, then
chooses CLI override > file > default. Dry runs and script planning also read
the file so command previews match execution; they do not create sessions
or run commands. The effective settings are available as reserved
`runtime.localWorkers`, `runtime.pnpmWorkspaceConcurrency`,
`runtime.nodeTestConcurrency` and `runtime.isolatedNodeTestConcurrency` template values, with unconfigured native
limits represented by null. The TypeScript bundle renders the pnpm limit
and forwards the Node limit to its native test scripts. Profile-isolated slow
Node packages use `isolatedNodeTestConcurrency` when configured, otherwise
the normal Node limit (or native default). Ordinary singleton groups and
Jest commands do not use this override.


The file is already ignored by Git. Session recording flags default independently: `session: {metadata: true, plan: false, events: false, result: true}`. Unknown keys and non-boolean settings fail validation. Mandatory instance logs are not disabled by these switches.

Session history has a separate positive integer timeout (in minutes), default
1440 (24 hours):

```yaml
sessionHistory:
  incompleteTimeoutMinutes: 1440
```

This is an age threshold for missing completion evidence, not a command
execution time limit. Long-running sessions may need a larger value. It does
not stop a process, alter a session, or manufacture a failed check.

```sh
pnpm --filter '@laoban/runtime-config' test
```

A tracked `.laoban/config.example.yaml` is supplied with the repository and initialisation demos. Copy it to `config.yaml` only to override defaults; the actual config remains machine-local and ignored.

The scripts debug message includes provenance: `(CPU default)`, `(.laoban/config.yaml)` or `(--workers)`, including an explicit value equal to the CPU count.

Environment workers use a distinct optional `workers` object. The shared
communication root defaults to `~/.laoban/worker-communication` for the current
user, even without a configuration file. Set `directory` to override that root
and `workingDirectory` to
a persistent cache root for explicitly named workers. Unnamed workers use an
OS temporary directory instead and remove it on graceful shutdown. `dispatch` selects the default named-script execution policy
(false if omitted). Environment workers are independent of the local
scheduler's concurrency. The worker executes the ordinary configured project script;
there is no worker-specific preparation command. Use `laoban <script> --worker` to override the default
and force worker execution, or `laoban <script> --local` to force local execution.
The flags are mutually exclusive.

The pure runtime parser validates local workers, native concurrency, patch
settings, environment workers, session recording and session history in that
order. Each section owns its defaults and validation; filesystem acquisition
remains separate. The first failing section determines the diagnostic (unknown
fields in an object are reported together, except for the ordered recording
flags). Omitted optional settings retain defaults; explicitly invalid settings
are rejected rather than silently treated as omitted.

Worker administration also accepts `--config <path>` to load an explicit
machine runtime file without workspace discovery (except that sync still needs
a developer repository). Relative worker paths are then based on that file's
parent directory, not the project. Missing explicit files are errors.

On a Windows developer PC with a pool initialized by `admin worker pool init`,
the CLI uses that pool's local communication directory when no explicit
`workers.directory` is supplied. Explicit configuration and the ordinary
dispatch defaults are unchanged. See the managed worker guide for setup.
