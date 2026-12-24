# @laoban/session

One validated script invocation owns one session, regardless of worker count or recursive script composition. The storage port is independent of scheduling and execution. The local adapter is constructed with the absolute observation directory (normally `.laoban/sessions`).

## Lifecycle

`runSession` allocates a unique directory, writes enabled start/plan documents, runs the supplied work and publishes a terminal result. Failed initialisation prevents work. Expected command failure is recorded; unexpected exceptions escape without fabricating a final result. Command outcome, evidence errors and result-publication outcome are distinct. A missing result is not evidence of success.

The machine-local `.laoban/config.yaml` selects recording:

```yaml
local:
  workers: 4
session:
  metadata: true
  plan: false
  events: false
  result: true
```

Defaults are shown. Every real invocation allocates a session; logs are mandatory regardless of options. Disabled publishers are no-ops. Optional `events.jsonl` contains start/completion evidence per executed instance (not durable status/profile history). Session metadata, plan and result are UTF-8 JSON, created exclusively. Concurrent native event appends are serialised in each store. Normalised JSON plans include expected relative `logPath` fields; skipped and blocked instances have no logs. Dry runs and inspection never allocate sessions.

## Output and projection

```text
.laoban/sessions/<session-id>/
  session.json
  result.json
  logs/
    module-id-domain/
      id-<encoded-instance-id>.log
    project-id-example/
      id-<encoded-instance-id>.log
```

The portable log path separates authored module/project owner from concrete instance identity. It is safe on case-insensitive filesystems: uppercase, punctuation and non-ASCII bytes are escaped, and long components use a SHA-256 digest. The plan maps identities to paths. A module's actual working directory may differ from its authored home.

`InstanceRecorder` acquires the write-once authoritative log before dispatch. The output sink receives raw bytes, including both stdout and stderr, in observed arrival order. The executor awaits writes, and closes/drains before completion. A runtime-exclusive task streams the combined bytes to stdout while it runs, without replay; other tasks replay the closed log under a session console queue. The console queue also protects optional command headers. Logs are streamed, not buffered as whole files. No guarantee of original ordering across separate child stdout/stderr pipes.

On completion (including non-zero exit), the local adapter projects the closed log into the actual working directory's `.log`. The first publication per canonical directory replaces the previous session's projection via same-directory temporary copy and rename; subsequent publications append. In-process concurrent writes to the same canonical directory are serialised, distinct directories are independent. Missing sources cannot truncate earlier logs. Independent CLI processes can contend on the convenience file; authoritative session logs remain unambiguous. Publication is in completion/publication order, not step number order. Unexpected interruption preserves partial authoritative logs and does not project them as completed work.

Log acquisition failure prevents dispatch. Later log write/close, event, console/replay and projection failures are accumulated separately from the real executor result. They fail the invocation without blocking descendants of commands which actually succeeded. Durable status/profile history and native cancellation are deferred. Session evidence can contain resolved commands, arguments and secret output; keep it local.

## Tests

Adapted from Haskell SessionSpec: all recording options, preservation of warnings, initialisation and finalisation failures, interrupted sessions, concurrent allocation/events, write-once logs, portable names, combined bytes, concurrent projection and aliases, evidence versus command result, runtime exclusive/live versus replay, serial writer recovery.

```sh
pnpm --filter '@laoban/session' test
```
