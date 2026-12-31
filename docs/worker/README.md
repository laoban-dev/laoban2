# Managed Windows environment workers

The manager is a separate installable application, `@laoban/worker-manager`,
with no dependency on the main Laoban CLI. Windows starts the manager service
automatically; the worker service is manual and starts when the manager's
durable desired state is running. Both use WinSW. The manager supervises service
state, not heartbeat age: a slow/busy worker is never killed. The stable worker
service launcher selects a versioned Laoban release at startup. Each launch
has a unique worker registration ID; the normal worker protocol, Git cache,
draining, sessions and JCL evidence stay unchanged.

## Quick start: three independent responsibilities

Use elevated PowerShell on each Windows machine. Work on a trusted private
LAN (Windows network profile **Private**, TCP 445 reachable from the workers).
Use published Laoban 2 releases containing these changes. Normal installation
selects and pins compatible versions and the supported WinSW checksum automatically.

### 1. Install the ordinary toolchain (any Windows PC)

Download [install-laoban.ps1](install-laoban.ps1) from a trusted release or the
source checkout. It installs missing Node.js/npm and Git via winget, requires
Node 24.7+, installs pinned pnpm and Laoban under
`%ProgramFiles%\LaobanTools`, and adds their command directory to the machine
PATH. It does not configure SMB, sign keys or install services.

```powershell
.\install-laoban.ps1
```

Open a new terminal afterwards. Repeat with identical versions to repair a
partial install; a different version is refused rather than silently
replacing the ordinary CLI. An already installed suitable Laoban and
toolchain can be used instead. If PowerShell policy blocks the script or npm
PowerShell shim, follow your normal administrator-approved script policy;
the installer does not bypass it.

### 2. Prepare SMB and worker trust (share host/development PC)

```powershell
laoban admin smb setup --dry-run
laoban admin smb setup
laoban admin smb status

laoban admin worker pool init
laoban admin worker pool status
laoban admin worker pool enrol worker1
```

SMB setup, pool init/enrol/remove and local service installation require an
elevated PowerShell terminal (Run as Administrator). Privileged mutations
check the process token before making changes. Read-only status and signed
manager requests continue to use the existing filesystem permissions.
Use `--dry-run` to see the planned paths, directory protection, encrypted
shares and firewall rule without changing the machine. The preview reports
whether the current Windows token is elevated; it does not guarantee that
Windows will allow every operation. Setup reports each operation before
running it and includes native PowerShell errors for non-secret operations.
If protection fails, an empty pool directory can be retried after correcting
the cause; do not delete an existing pool containing data.

SMB setup only prepares Laoban's default share directories at
`%ProgramData%\LaobanPool`, the encrypted shares
`\\<computer>\worker-communication` and
`\\<computer>\worker-management`, and a TCP 445 inbound firewall rule for
the Private profile and local subnet only. It does not initialize worker
trust, enrol accounts or install services. It does not change the network
profile, open guest access, override existing firewall policy or adopt a
foreign share. SMB status reports the shares and firewall independently.
Pool init composes the same idempotent SMB setup (the first command can be
omitted), then creates the signing keys and pins the initial release
settings automatically. An incomplete setup or an SMB-only setup is not an active worker pool or a dispatch default. Ordinary worker commands continue to use their usual communication settings.
Repeating init reuses the keys; explicitly supplied release defaults cannot
change silently. Advanced users may override the Laoban or manager version and
provide a legacy WinSW 2.12 checksum. New pools use the pinned WinSW 2.15.0 x64
asset and publisher checksum; existing pools retain their recorded release.
A later enrolment can explicitly select a different release for a new worker.

Enrol creates two randomly named local accounts on the share host, using
independent random passwords. The ordinary execution identity gets Change and
Modify access only to the execution directory. The manager identity also gets
management access. Neither account is added to Administrators. The protected
enrolment directory contains both installation scripts, an enrolment JSON, control public
key and evidence private key, **never the control private key**. Keep the
directory private: it contains credentials and signing material. Do not send
it by email, store it on the shares, or put it in Git. Transfer it to the
worker using trusted administrator-controlled media, then run from an elevated
PowerShell terminal inside that directory.

### 3. Set up the worker (each worker PC)

```powershell
.\install-laoban.ps1
laoban admin worker setup
```

In a new elevated terminal, if necessary, change back to the enrolment
directory. The setup command reads enrolment.json from the current folder by default; use
`--enrolment` to select another local file. It uses the trusted scripts shipped with the
installed CLI, not executable scripts supplied alongside the enrolment JSON.
It checks that Node/npm and Git already exist and uses the existing worker
installer to stage the private pnpm toolchain, manager, WinSW and versioned
worker release. It does not install the ordinary CLI or provision the SMB host.
An existing enrolment JSON and its companion key files from the preceding
release also work with the new command; use the new standalone installer
if needed. The direct bootstrap remains available as a compatibility entry
point (`.\install-laoban-worker.ps1 -Enrollment .\enrolment.json`).
It can provision missing Node/Git using the shared toolchain helper.

The worker installer installs both services. It stores the
manager's SMB credential under the administrator/SYSTEM-only private directory;
the worker's distinct execution credential is readable by NetworkService.
These are local files protected by ACLs, **not encrypted at rest**. The
actual service processes establish nonpersistent UNC SMB connections using
their own credentials (not global mappings, interactive logins or drive
letters). Startup checks actual create/rename/read/delete access. The
administrator's bootstrap waits for the manager to report the matching worker
registration; failures are reported rather than silently assumed successful.
Windows policy may prohibit local-account network logons or SMB mapping in a
service context; the real Windows pilot is necessary, and the installer
does not weaken those policies.

On the development PC, absent explicit runtime `workers.directory`, ordinary
worker discovery and dispatch use the initialized pool's local communication
directory. An existing explicit directory continues to win; remove or update
it to use the new pool. Dispatch remains opt-in unless you explicitly set
`workers.dispatch: true`. Management commands use the initialized local
management directory and keys when omitted; explicit external pools still
require their own keys.

```powershell
laoban admin worker list
laoban admin worker manager list
laoban admin worker manager diagnostics worker1
laoban pwd --worker
laoban check --worker
laoban admin worker manager restart worker1
```

Run `pool enrol worker2` etc. only after the pilot succeeds. Repeating enrolment
for a name and identical settings retains the exact same credentials and
keys. Do not use the same enrolment on two computers. Securely remove the
transfer copy after installation. Pool status reports owned shares, firewall,
key pairing and enrolment access; manager list shows authenticated live
heartbeats. Check local service logs if a worker fails registration.

After draining and uninstalling the workers on their PCs,
`laoban admin worker pool remove --confirm` removes only the owned shares and
firewall rule, disables the enrolled SMB accounts, and retains all local
configuration, evidence, keys and enrolment records. Reinitializing and
reenrolling a worker restores the network access. This is not a key rotation
or secure deletion command.

To remove only the SMB shares and firewall, stop the clients first and use
`laoban admin smb remove --confirm`. This preserves data, signing keys,
enrolments and accounts, but suppresses local pool defaults until SMB setup
succeeds again. After recreating the shares, rerun enrol for each worker to
restore its share grants; no new credentials are issued. A removed worker
pool stays disabled until explicit pool init, even if SMB alone is recreated.

The remaining manual procedure is still supported, including domain-managed
or separately authenticated shares.

## Prepare the pool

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

## Manage from the development PC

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

## Local administration and troubleshooting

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
