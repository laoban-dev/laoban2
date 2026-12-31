# Managed Windows environment workers

The manager is a separate installable application, `@laoban/worker-manager`,
with no dependency on the main Laoban CLI. Windows starts the manager service
automatically; the worker service is manual and starts when the manager's
durable desired state is running. Both use WinSW. The manager supervises service
state, not heartbeat age: a slow/busy worker is never killed. The stable worker
service launcher selects a versioned Laoban release at startup. Each launch
has a unique worker registration ID; the normal worker protocol, Git cache,
draining, sessions and JCL evidence stay unchanged.

## Quick start

Use elevated PowerShell and published matching Laoban 2 and worker-manager
releases. See the [complete installation guide](../worker-installation.md).

On the development PC:

```powershell
laoban admin smb setup --dry-run
laoban admin smb setup
laoban admin smb status
laoban admin smb access
```

The last command is needed for workgroup PCs without preconfigured service
access. It creates one execution-only SMB identity for the fleet. The
credential file is stored in the protected pool root, outside the shares.
It is not an enrolment. Read the password privately on the host and enter
it in each worker's secure prompt. Do not put credentials on the share.

On each worker PC, after downloading and reviewing the ordinary installer:

```powershell
.\install-laoban.ps1
$shareHost = Read-Host 'Computer name of development PC'
$smbUser = Read-Host 'Worker SMB username (HOST\user)'
laoban admin worker setup --directory "\\$shareHost\worker-communication" --smb-user $smbUser
```

Omit `--smb-user` if service-context authentication is already configured.
Use a trusted private LAN. The host's SMB setup does not change the network
profile, allow guest access or open the firewall outside the Private profile
and local subnet. The worker's own service connects to the execution share;
the installer verifies registration using the manager's independent
connection. Local credentials are ACL-protected, not encrypted at rest.

On the development PC:

```powershell
laoban admin worker list
laoban pwd --worker
laoban check --worker
```

For ongoing read-only inspection, run `laoban serve` on the development PC
and choose Workers. This uses the same communication directory as the list
command, refreshes current worker and JCL evidence every five seconds, and
shows accepted script console tails. It never removes expired registrations
or starts, stops or dispatches work; use the CLI for those operations.

No separate registration or enrolment is required. The normal worker
registration, heartbeat and JCL mechanisms are the pool membership.
A local supervising manager uses local private signing keys and retains
the existing automatic recovery mechanisms. Existing installations with
signed remote management continue to operate; the direct setup path does
not give the execution identity privileged management access.

Pilot the first real Windows worker, including reboot, before deploying the
rest. Repeat setup on each remaining PC using its unique computer name or
`--name`.

The following commands are available locally for direct installations:

```powershell
laoban admin worker service-status
laoban admin worker restart-service
laoban admin worker stop-service
laoban admin worker start-service
```

The remaining advanced procedure is optional, not a prerequisite for ordinary worker execution.

## Advanced: manually configure signed remote management

1. Publish/install released versions of Laoban and the independent manager
   that contain this change. Use exact versions, not `latest`. Earlier
   Laoban versions without the service registration-ID option are not valid
   managed worker releases.
2. Provision two distinct SMB directories, for example
   `\\devpc\worker-communication` and `\\devpc\worker-management`.
   The execution share is unchanged. Protect management requests/evidence
   with separate share and filesystem ACLs wherever possible. The manager
   service explicitly runs as LocalSystem (it controls local Windows services);
   the worker defaults to NetworkService, or LocalService if configured.
   On a domain both LocalSystem and NetworkService may authenticate to SMB
   as the machine account: **share ACLs alone do not distinguish them**.
   Management commands and all management evidence therefore use Ed25519
   signatures. On workgroup machines provision suitable authenticated service
   access separately; mapped drives and interactive user credentials are not
   available to Windows services. Do not enable anonymous SMB access.
3. On the development PC generate two distinct keypairs in a protected folder:

   ```powershell
   laoban admin worker manager keygen --private-key C:/keys/control-private.pem --public-key C:/keys/control-public.pem
   laoban admin worker manager keygen --private-key C:/keys/evidence-private.pem --public-key C:/keys/evidence-public.pem
   ```

   Keep control-private.pem only on administrator machines. Distribute
   control-public.pem and evidence-private.pem to managers via trusted
   administrator-controlled media. Keep evidence-public.pem on the developer
   machine. The shared evidence signing key trusts every machine administrator
   in this pool; it must not be readable by the low-privilege worker or stored
   in the worker or management share. Protect private key files with NTFS ACLs.
   A worker with shared directory access could deny service or replay old
   signed snapshots; it cannot forge new management commands or results.
   Expired heartbeats cannot be used to offer work. Local receipts prevent
   repetition of accepted management IDs, including after manager restart.

## Bootstrap each machine

Copy [install-laoban-worker.ps1](install-laoban-worker.ps1) and the shared
[install-laoban.ps1](install-laoban.ps1) into the same local directory.
Run it from an elevated PowerShell terminal. This example uses placeholders
for published exact versions and the independently verified SHA-256 of the
WinSW 2.12 x64 executable (or pass `-WinSwPath` for a trusted local copy).

```powershell
.\install-laoban-worker.ps1 -Name worker1 `
  -CommunicationDirectory '\\devpc\worker-communication' `
  -ManagementDirectory '\\devpc\worker-management' `
  -LaobanVersion '<published-laoban-version>' `
  -ManagerVersion '<published-manager-version>' `
  -ManagementPublicKey C:\keys\control-public.pem `
  -EvidencePrivateKey C:\keys\evidence-private.pem `
  -WinSwSha256 '<verified-64-hex-digest>'
```

The compatibility bootstrap uses the shared toolchain helper to install missing
Node/Git using winget, requires Node 24.7+,
installs npm packages with scripts disabled and exact versions, installs
pnpm into the machine tools directory, verifies the WinSW binary digest,
writes explicit machine configuration and protects the local installation
with administrator/SYSTEM ACLs. Worker permissions are read/execute for
code, Modify for its own cache, launch files and log subdirectory only.
The evidence key has a protected administrator-only directory. Registry
access is for installation/update only; management traffic uses files.

It installs both services through the service adapter, grants log access
and starts the manager. Rerunning with identical inputs reuses the
installation and does not overwrite an active worker release. The manager
version remains pinned until deliberately serviced by an administrator.
Services do not acquire remote share credentials automatically; check both
service identities actually have access from the service context. A bootstrap
success is not proof of remote registration.

## Manage a manually configured signed remote fleet

```powershell
$pool = '\\devpc\worker-management'
$key = 'C:/keys/control-private.pem'
$evidence = 'C:/keys/evidence-public.pem'
laoban admin worker manager list --management $pool --evidence-key $evidence
laoban admin worker manager diagnostics worker1 --management $pool --evidence-key $evidence
laoban admin worker manager stop worker1 --management $pool --key $key --evidence-key $evidence
laoban admin worker manager start worker1 --management $pool --key $key --evidence-key $evidence
laoban admin worker manager restart worker1 --management $pool --key $key --evidence-key $evidence
laoban admin worker manager update --all --version '<published-version>' --management $pool --key $key --evidence-key $evidence
```

All selected managers must be live before a fleet operation starts. The next
request is offered only after the previous result is positively verified,
so an ambiguous timeout or failed upgrade stops the rolling operation.
A request can be inspected in its retained directory by ID: signed
`acceptance.json` records admission, `result.json` records an immutable
success, failure, expiration or unknown outcome. Requests are signed only
when offered and expire one hour after signing; a timed-out admitted
request remains ambiguous and is never automatically retried. Keep machine
clocks synchronized. Corrupt records are reported and isolated, not deleted;
fleet-wide commands fail preflight if a manager cannot be authenticated.
Read-only diagnostics use the last signed heartbeat and metrics snapshots,
including pending rollback, without submitting a privileged command. Inspect
timestamps for staleness. No control private key is needed for diagnostics. The manager
writes its heartbeat every two seconds and latest machine metrics every
minute; telemetry failures are reported locally and retried without
blocking worker execution. Metrics include CPU utilisation, logical cores,
memory/disk free, service state, desired state, version and manager restarts.
Old snapshots are marked stale; no per-minute historical files are retained.

The update stages the exact npm release in a new local directory, persists
the previous/target versions and desired state before draining, changes the
pointer only after stop confirmation, then verifies a fresh matching worker
registration. If startup fails or the manager is interrupted mid-switch,
the manager restores the old version before accepting new requests. If
rollback is blocked by an ambiguous service stop, the transaction remains
pending, and no further worker starts are attempted until recovery is safe.
A deliberately stopped worker stays stopped; a staged version is not
startup-verified until its next start. The manager never deletes versions,
JCL evidence or caches. It never force-kills on heartbeat expiry. The manager is the sole worker restart controller for fresh installations;
Windows restarts the manager itself. For older installed definitions,
uninstall and archive the retained worker service deployment before
reinstalling to remove the old SCM worker recovery policy. The manager
reconciles both desired running and desired stopped states. It confirms
registration even for an update to the currently installed version.

When a managed launcher witnesses the nonzero exit of a child previously
verified as registered, the next launch uses a fresh isolated cache generation
under worker-run. The old checkout and lock remain untouched because child
processes might still be using them. A clean stop retains the selected cache.
If a launcher dies without witnessing the child exit or the child never
registered, recovery remains conservative; do not remove the lock without
confirming that the worker and its descendants stopped. Named unmanaged
workers retain the original previous-boot-only recovery rules. Managed cache
generation recovery requires a Laoban release supporting --cache-directory.

## Legacy configuration and troubleshooting

```powershell
laoban admin worker service-status --config C:/ProgramData/LaobanWorker/manager.json
laoban admin worker start-service --config C:/ProgramData/LaobanWorker/manager.json --key $key --evidence-key $evidence
laoban admin worker stop-service --config C:/ProgramData/LaobanWorker/manager.json --key $key --evidence-key $evidence
laoban admin worker restart-service --config C:/ProgramData/LaobanWorker/manager.json --key $key --evidence-key $evidence
laoban admin worker uninstall-service --config C:/ProgramData/LaobanWorker/manager.json
```

The local install-service command accepts the same machine JSON and exact
initial version; bootstrap is preferred because it also prepares permissions.
Uninstall stops the manager before draining/uninstalling the worker and
retains files and logs. Consult the two WinSW log directories under
`services/service-laoban-{manager,worker}-<name>/logs`, the local state and
receipts, manager heartbeat/metrics and the existing worker console logs.
The local manager ownership lock excludes duplicate foreground or service
invocations. It can recover on a positively identified later boot or when
the recorded manager PID is conclusively absent on the same boot; ambiguous
or malformed evidence fails closed. The lock is machine-local, not a
distributed lease: assign a unique worker name to each PC.
Manager self-update is intentionally not an ordinary remote management command:
an administrator may uninstall and archive the retained service deployments,
replace the pinned manager installation/configuration, then reinstall using
the retained worker state. Never change a deployed executable in place.

## First machine acceptance

Before deploying to the other five, verify on a real Windows machine:
signing trust and SMB access as each service identity; bootstrap rerun;
manager and worker registration; compilation/test dispatch; stop during a
long job and retained evidence; both services after reboot; a real staged
upgrade and forced validation failure with rollback; manager interruption
during an upgrade; explicit stop across reboot; authenticated diagnostics
and rolling update through a second machine. Native Windows and package
publication are not established by the simulated regression suite.
