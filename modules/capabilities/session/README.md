# @laoban/session

One validated top-level script invocation owns one session, regardless of worker count, recursive script composition or nested subprocess invocations in the same workspace. The storage port is independent of scheduling and execution. The caller supplies SessionLogPaths from the storage adapter whenever persisted log names are needed. The `@laoban/node-session` adapter is constructed with the absolute observation directory (normally `.laoban/sessions`).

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

Defaults are shown. Every real top-level invocation allocates a session named `YYYY-MM-DD-NNN-command` (UTC date, next sequence after the highest existing number that day); logs are mandatory regardless of options. Disabled publishers are no-ops. Optional `events.jsonl` contains start/completion evidence per executed instance (not durable status/profile history). Session metadata, plan and result are UTF-8 JSON, created exclusively. Concurrent native event appends are serialised in each store. Normalised JSON plans include expected relative `logPath` fields; skipped and blocked instances have no logs. Dry runs and inspection never allocate sessions.

## Inherited sessions

A root session is active only while its owner is running. The child command
environment carries the session ID, canonical workspace root, root command
and calling instance (`LAOBAN_SESSION`, `LAOBAN_SESSION_ROOT`,
`LAOBAN_SESSION_COMMAND`, `LAOBAN_PARENT_INSTANCE`). The CLI joins only in
the same workspace. A stale or missing matching parent fails before dispatch;
a different workspace allocates independently. A matching read-only
`admin metrics --session current` resolves the outer session; dry runs never
join or allocate. The temporary `.active` lifecycle marker is not a lock.
Abrupt process termination can leave it behind; ordinary exits remove it.

Each child reserves a readable unique invocation directory atomically under
the root session's `invocations/` directory. Its enabled metadata
(`invocation.json`), plan, events and result are written there; only the root
writes the root documents. The child process exit code still controls
prerequisite readiness. A child has a distinct invocation ID and parent
instance, and its status/profile instance IDs and log filenames are scoped
to that invocation. Observations retain the root command in `invocation`,
the actual leaf in `script`, and the optional child `invocationId`.
Existing observations and root plan/log paths remain valid. The root CLI
records its starting Git metadata and, when metadata and result recording
are enabled, its ending Git snapshot under `completionMetadata.git`.

## Output and projection

```text
.laoban/sessions/<session-id>/
  session.json
  result.json
  logs/
    module-@laoban_graph/
      compile-step-001-group-002.log
    project-@laoban_laoban2/
      test-step-001-group-003.log
```

The portable log path separates authored module/project owner from concrete instance identity. Scoped names keep `@` and replace `/` with `_`. Literal underscores, uppercase and unsafe or non-ASCII bytes use a distinct escape alphabet, so names do not collide on case-insensitive filesystems. Long components use a SHA-256 digest. A session's concrete expansion groups are uniquely numbered, so the script, step and group identify a log within its owner directory. Non-plan recorder identities use an escaped fallback. The plan maps opaque graph identities to actual paths; new observations retain the actual `logPath` (including reports from a workspace producer). Old observations continue to use the former encoded path convention. A module's actual working directory may differ from its authored home.

`createInstanceRecorder` returns an `InstanceRecorder` with its own console queue. It acquires the write-once authoritative log before dispatch. The output sink receives raw bytes, including both stdout and stderr, in observed arrival order. The executor awaits writes, and closes/drains before completion. A runtime-exclusive task streams the combined bytes to stdout while it runs, without replay; other tasks replay the closed log under a session console queue. The console queue also protects optional command headers. Logs are streamed, not buffered as whole files. No guarantee of original ordering across separate child stdout/stderr pipes.

On completion (including non-zero exit), the local adapter projects the closed log into the actual working directory's `.log`. Each completed log contributes an immutable reference to a per-session, per-canonical-directory projection journal beneath `logs/.projection`. Atomic directory allocation and ready-file publication let independent adapters contribute without resetting each other's history. The adapter streams all ready logs into a same-directory temporary file and replaces `.log` atomically; it rechecks the journal after publication to converge if another writer completed concurrently. On Windows the filesystem adapter retries transient EPERM, EACCES or EBUSY rename failures with a bounded backoff; persistent errors remain evidence failures and the old destination is never deleted to force a rename. This favours correctness over append-only performance for directories with many logs. Wrapper output can also contain its children's output; the authoritative logs retain both views. Separate top-level sessions may still contend for the convenience file. Missing sources cannot truncate earlier logs; unexpected interruption preserves partial authoritative logs and does not project them as completed work.

Log acquisition failure prevents dispatch. Later log write/close, event, console/replay and projection failures are accumulated separately from the real executor result. They fail the invocation without blocking descendants of commands which actually succeeded. Durable status/profile observation is separate from log recording (see below). Native cancellation is deferred. Session evidence can contain resolved commands, arguments and secret output; keep it local.

## Session history

`readSessionHistory(access, workspaceRoot)` reads session and result
documents through the filesystem port. It does not require the current
configuration or Git and does not read logs or create directories. Missing
metadata/result documents support recording flags and interrupted sessions;
malformed documents produce warnings and unknown fields rather than
inventing success or failure. Linked entries are not followed. The pure
`selectSessionHistory` projection filters before limiting; it orders by
recorded start time (completion time for result-only sessions), falling
back to the session date and numeric ordinal when neither was recorded.

### Incomplete session timeout

The CLI decorates session history acquisition with the machine-local
`sessionHistory.incompleteTimeoutMinutes` setting (default 1440) and an
injected wall clock. A root session with no recorded completion is timed out
once its age reaches that threshold. When start metadata is absent, the
allocation ID's UTC date supplies a conservative upper bound (end of day);
legacy IDs without a valid date stay unknown. Real completion always wins.

The derived `timedOut: true` flag is recalculated on each acquisition, outside
any document memoisation. No result, success/failure, completion time, active
marker or event is written or changed. Missing result recording is also absence
of evidence, not proof of interruption. A timeout does not terminate a process
or authorise cleanup or lock recovery. It simply stops old incomplete history
from being considered live forever, and is available for a future incremental
snapshot boundary. Raw document readers continue to return recorded evidence.

### Structured evidence access

Commands receive a shared SessionDataAccess from their composition root.
The filesystemSessionData adapter wraps the existing filesystem reader;
history preserves warning/error outcomes and optional activity, invocation, plan and
result reads expose available evidence without inventing a completion. Event
lines are decoded individually so an interrupted append does not lose earlier
events. The CLI supplies a non-following file revision inspector to enable
per-adapter in-memory memoisation of successfully decoded session, result, plan and
invocation JSON documents. History discovery still runs on each request;
documents acquired from disk share one memo regardless of which semantic
method acquired them first. Each reuse checks the current file
revision, including after a write or integration-lock boundary. A missing,
unreadable or changing revision falls back to fresh acquisition; failed JSON
decodes are never remembered. A newly written result, changed document or
same-name replacement is discovered without an explicit invalidation call by
direct document access (and by history without the persistent snapshot).

The memo lives only for the lifetime of the adapter (normally one CLI
invocation), coalesces simultaneous reads of the same revision and retains
at most 8192 documents or 64 MiB of source JSON bytes, whichever is reached
first. This is a source-byte budget, not an exact heap-size limit; least
recently used entries are evicted. Adapters without revision inspection read
fresh as before. Returned documents are read-only evidence. Activity markers,
event journals and invocation directory membership always read fresh.

Consumers and freshness requirements:

| Consumer | Evidence | Freshness |
| --- | --- | --- |
| Patch/task status, receive, migration | History and delivery events | Fresh on every call, including after writes or obtaining the integration lock |
| Resolution planner | Root result or nested check invocation and result | Missing evidence falls back to existing observation history |
| Admin sessions and log selection | Session history | Read-only snapshot for the invocation |
| Admin metrics Git display | One recorded invocation | Read-only, no live Git lookup |
| Retained cleanup | Session history | Bypass persistent snapshot; read before deletion; filesystem preflight remains authoritative |

The patch projection still interprets delivery events and patch-number
migration; those are not generic session concepts. Observation journals,
large logs, failure reports, archive copying and deletion preflight remain
separate access paths. The adapter does not eagerly read those payloads.
The existing low-level history helpers are retained for compatibility and
adapter tests and still read fresh; command code uses the semantic port.
Completed-session event appends (legacy patch-number migration) are visible
without invalidating the structured-document memo.

### Persistent incremental snapshot

The native CLI maintains a versioned, disposable projection at
`.laoban/cache/session-history.json`, shared across invocations. Sessions are
the only authoritative store. Keep `.laoban/cache/` ignored by Git, as in
the built-in demos; older repositories may need that ignore rule. The snapshot
contains warning-free structured history rows (identity, timestamps, verdicts, invocation and completion
metadata), not raw command results, events, logs, task state or decisions.
Completed session documents are assumed immutable. Direct document acquisition
still uses the revision-aware memo; events and nested evidence remain fresh.

Each acquisition lists the current session directory names once and reconciles
them with the previous snapshot by exact ID. Completed rows require no session
directory or document inspection. Newly discovered sessions (including
backdated IDs) and recent incomplete sessions read their documents. Expired
incomplete rows use cheap existence probes for a late result or previously
absent metadata; if either appears, the row is read again. A timeout is derived
from the injected clock and current configuration, never persisted. Sessions
with warnings are reacquired, so corruption is not frozen and recovery is
visible. Removed directories disappear from the projection.

The history adapter accepts an optional pure domain projection when composing
the service. It is applied to both fresh rows and reused snapshot rows; a
changed projection causes the existing disposable snapshot to be republished.
Laoban supplies its delivery-owned legacy impact normaliser, which validates
the original graph evidence and retains only the calculated impact receipt.
Raw session documents and event streams remain authoritative and untouched.

The capture timestamp describes the last publication, not a discovery cutoff.
An older snapshot from a concurrent writer cannot hide newly discovered IDs or
late completion. Unchanged rows do not require rewriting the snapshot.
Publication uses a same-directory temporary file and atomic rename. Missing,
invalid-version, malformed or inaccessible caches fall back to normal history;
write failures do not fail history acquisition. Cache files are not trusted
for deletion preflight. Normal and full clean discard the cache, and dry-run
does not create or update it. If manually editing completed documents or
reusing a session ID outside Laoban's cleanup/allocation mechanisms, discard
the cache first. The assumption is immutability, not protection against
intentional modification of the cache.

## Tests

Adapted from Haskell SessionSpec: all recording options, preservation of warnings, initialisation and finalisation failures, interrupted sessions, concurrent allocation/events, write-once logs, portable names, combined bytes, concurrent projection and aliases, evidence versus command result, runtime exclusive/live versus replay, serial writer recovery.

```sh
pnpm --filter '@laoban/session' test
```

## Durable status and profile observations

Both JSON decoders share ordered, pure validation of observation identity and
optional evidence fields before constructing a typed observation. The first
invalid common field retains its historical diagnostic; status outcomes and
profile intervals are validated only after common identity succeeds.

The schema-1 record format and dispatch decorator are ported from the Haskell
session library. `ObservationStore` appends typed records; `ObservationSource`
reads and validates them independently. Neither port knows about scheduling
or CLI presentation. `observeExecution(store, clock, enabled, identity, action)`
returns the unchanged command outcome and independent observation evidence errors.

Only an actual dispatch with effective `status: true` records status and
profile. Disabled observations touch neither clock nor storage. Guard skips,
blocked tasks, dry runs, synthetic references and denied mandatory log
acquisitions do not produce observations. An expected executor error or
nonzero exit is recorded as a semantic failure; unexpected
exceptions/cancellation do not fabricate completion. Publication failure fails
session evidence but does not change DAG readiness. Both append attempts are
independent. Wall-clock failures do not invent a timestamp.

Both records have flat fields: `schemaVersion: 1`, `session`, `instance`,
`invocation` (top-level script), `script` (leaf script), `step`, `directory`
(workspace-relative with forward slashes, or absolute outside the workspace),
`finishedAt` (UTC), and optional `attribution` containing authored `project`,
`module` and `component` names. Attribution is not inferred from the
command's current directory. Workspace commands have null module/component.
Status adds `succeeded`, `exitCode` (null for non-process operations or
executor errors), `errors`, and `warnings`. Profile adds integer `durationNs`.
Join on (session, instance), not just directory/script. Duration uses the
injected monotonic clock and excludes queue time, log acquisition/finalisation,
replay and history publication. Startup and output draining within dispatch
are timed. JavaScript's numeric representation rejects durations outside the
nonnegative safe-integer range instead of silently losing precision.

### Local publication

The local adapter receives the workspace's absolute `.laoban` directory and
creates history paths lazily. Each module/project owns one append-only JSONL stream. New history is
namespaced so it cannot collide with legacy session shards:

```text
.laoban/
  status/__workspace.jsonl
  status/by-module/modules/utilities.jsonl
  profile/__workspace.jsonl
  profile/by-module/modules/utilities.jsonl
  profile/by-project/child-project.jsonl
```

The file is chosen using the owning module's workspace-relative directory,
not the command's working directory. Workspace records belong to the project
root; the root workspace uses `__workspace.jsonl`, child projects use
`by-project`. Unsafe path components are encoded, external ownership falls
back to an escaped identity. Records retain full session, instance, script,
working directory and attribution fields unchanged.

Session allocation uses the same sequence-numbering utility as ZIP and
atomically creates the final session directory, retrying if it already exists.
Concurrent different commands can share a sequence number but their full IDs
remain distinct. Profile and status appends and reads use a process-local
serial queue; each record is appended as one complete JSONL string.
There are no filesystem locks. Concurrent CLI processes writing the same
history file are not guaranteed to avoid interleaving, especially for large
rows. An interrupted append may leave a partial row. Readers report malformed
records rather than silently discarding them. This is diagnostic history, not
transactional storage. Run `laoban clean` only when no scripts are active.

Readers accept previous flat Haskell schema-1 JSONL and TS session-sharded
files without rewriting them. Missing history is empty, reads leave no
persistent files or directories. Unsupported schemas, malformed records,
duplicate (session, instance) observations and IO errors are explicit with
file/line context where applicable. Legacy observations may omit attribution.
Status and profile reads are separate. Histories are machine-local and
excluded from Git. CLI internal `--profile` and optional session events are
independent of durable history. `laoban clean` retains the latest ten session
IDs (override with --last) and associated status/profile records across all
supported layouts. It removes older sessions and compacts JSONL files.
`laoban clean --full` removes the full trees, including latest results and
local logs. Compaction preserves original retained rows; it is not a
transaction across multiple files. Do not clean while scripts are running.

Tests port the Haskell observation/reader contracts plus concurrent in-process publication, sequential independent
process publication, concurrent session allocation, clock faults and CLI dispatch integration. Pure historical
projections are described below. Administrative queries are exposed by the CLI.

## Pure history projections (Phase 12b)

`history.ts` ports Haskell's `Laoban.Session.History`. It consumes the
validated observation records from either source, has no IO, and does not
consult current configuration. The same projections work for imported records
or another future observation store.

```typescript
import {
    statusHistory, profileHistory, recentHistory, failedHistory,
    statusColumns, statusRows, successfulProfiles, profileRows
} from '@laoban/session';
import {valueOrThrow} from '@laoban/errors';

const statuses = statusHistory(valueOrThrow(await source.readStatus()));
const profiles = profileHistory(valueOrThrow(await source.readProfile()));
const latest = recentHistory(1, statuses);
const matrix = statusRows(statusColumns(latest), failedHistory(latest));
const timings = profileRows('mean', recentHistory(10, successfulProfiles(statuses, profiles)));
```

Here `source` is an injected `ObservationSource`. The histories comprise
sorted structural-key entries (directory, leaf script for status; directory,
leaf script, step for profiles), each with a nonempty
chronological list of observed session samples. A sample retains every
observed concrete attempt, sorted by completion time then instance ID;
samples sort by their last completion time then session ID. Raw storage
order is irrelevant. UTC timestamps retain sub-millisecond precision for
legacy Haskell events. Grouping and filtering do not modify caller records.

- `recentHistory(n, series)` selects the last n samples **per series**,
  in chronological order. Zero/negative n removes all entries.
- `sampleStatus` returns `failed` if any recorded attempt failed, otherwise
  `warned` if any warned, otherwise `passed`. `failedHistory` retains only
  series whose latest observed sample failed.
- `statusColumns` returns sorted leaf-script names; `statusRows` produces
  a rectangular directory-by-script matrix with null for missing cells.
  Missing evidence is not an invented result.
- `successfulProfiles` requires a corresponding status sample with exactly
  the same observed instance identities and metadata and no failures.
  A warning remains successful. Missing status, missing timing and duplicate
  attempt IDs are excluded. Filter successful samples *before* limiting the
  profile window if querying the last n successful sessions. Matching
  observations are not proof that all intended commands actually ran.
- `summariseProfile` gives latest, mean, minimum, maximum and count of
  measured elapsed durations in the selected sessions. `elapsedProfiles`
  associates workspace producers by their logical step occurrence, project,
  session and invocation. Each new producer records its process-local
  monotonic start (`startedNs`) and duration; the step spans the earliest
  observed dispatch start to the latest observed dispatch finish, including
  gaps, not a sum or the longest producer. A workspace step counts once.
  Module timings, repeated step occurrences and legacy records without an
  interval remain separate measurements. Raw profiles retain every producer
  for correlation and diagnostics. A step has its own series. `profileRows` sorts
  by directory/script/step or descending last, mean, min or max, with stable
  key tie-breaks.
- `sampleWorkDuration` explicitly sums measured work when that is wanted,
  not elapsed wall time (the former `sampleDuration` name is a compatibility
  alias). This is not used by profile summaries.
- `successfulProfiles` preserves whole-script/session status correlation
  before splitting the eligible observations into step series, so a missing
  or failed sibling cannot appear as a successful session.

Like Haskell's Integer and Rational, measured durations and intermediate totals use `bigint` and
the mean is a reduced exact ratio of two bigints. This prevents overflow even
when individually safe durations sum beyond Number.MAX_SAFE_INTEGER, and
sorts exact means without double rounding. These pure results are not directly
JSON-serializable; the CLI presentation layer must explicitly project them
to its chosen JSON representation. The recorded schema-1 observations
remain ordinary JSON numbers and are unchanged.

The CLI consumes these projections through the read-only ObservationSource port.
See [status and profile history queries](../../cli/README.md#inspect-status-and-profile-histories).


## Generic metric projection

`latestMetricSession(statuses)` identifies one latest observed session after
filtering. `metricRows(session, statuses, profiles)` joins status to timing
by full observation identity and sums repeated attempts within one directory,
script, owner and measurement kind. Missing or mismatching timing produces
null instead of zero. Execution rows remain distinct from metric-bearing
rows, so a workspace producer is not counted again as a module report.
`metricTotals(rows)` sums metric-bearing rows separately by script and scope;
no workspace/module double counting. Fields are additive numeric metrics,
not arbitrary statistics to average; absent measures contribute no value.
Durations are accumulated exactly with bigint. The projection is pure and
works for any result extractor or observation adapter.

### Failure retry projection

`failingModuleScripts(records)` returns the latest failed leaf-script identities grouped by authored project and module. It shares the ordinary session ordering and status aggregation rules, regardless of working directory or root invocation. Workspace-only and unattributed observations cannot identify a retry module. The projection is pure: it neither writes history nor clears failures.

A quiet instance request records and projects exactly as usual, but does not stream or replay successful command output. Failed commands replay their closed log even if runtime-exclusive. An explicit command header is still presented. A recorder without a console sink never replays, including on failure.
