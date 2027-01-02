---
title: Windows worker troubleshooting
layout: default
---

[Installation quick start](worker-installation.html)

# Windows worker troubleshooting

## Installation

The three entry points are ordinary downloadable PowerShell scripts:
[install.ps1](https://laoban.dev/install.ps1),
[host.ps1](https://laoban.dev/host.ps1) and
[worker.ps1](https://laoban.dev/worker.ps1).
They share [bootstrap.ps1](https://laoban.dev/worker/bootstrap.ps1) and the
[toolchain installer](https://laoban.dev/worker/install-laoban.ps1).
Review the sources before executing downloaded code. They use HTTPS and
do not change the Windows execution policy. You can run `laoban` and `pnpm`
in the same PowerShell window after installation; rerun the same installer
to repair a previous installation that reports a disabled PowerShell shim.

Run the quick start in normal Windows PowerShell. Approve elevation for
the installation and, on the host, the SMB setup. If approval is cancelled
or a step fails, resolve its reported error and rerun the same command.
Rerun the same quick-start command to upgrade to the published Laoban release
or repair an existing installation. It retains the pnpm version and records the
exact installed Laoban version. If a filesystem-only worker has never registered
successfully and its services and processes are inactive, setup refreshes the
incomplete manager installation and initial worker release. It retains the
selected host, service identities, keys, caches and logs. An already verified
worker keeps its independent manager version; the manager drains accepted jobs
before upgrading the worker release. An old
sign-in worker must be drained before migrating; the installer disables only
stopped Laoban-owned sign-in tasks, removing them after verified service setup.
Do not use a separate global npm installation to upgrade Laoban.
If you need to use npm independently in PowerShell, use `npm.cmd`; this avoids
the blocked npm PowerShell shim without changing execution policy.

If winget is missing, install or update Microsoft's App Installer. Laoban
requires Node 24.7 or later. If an existing installation predates Windows service
worker setup and no suitable release is published, publish the new release on
the development PC and retry the same quick-start command. If Git or Node was
installed separately, the toolchain installer checks the existing tools.

## Share access

On the host, in administrator PowerShell:

```powershell
laoban.cmd admin smb status
laoban.cmd admin smb setup --dry-run
```

The host network must be Private and trusted. Windows owns authentication
and authorization. Ordinary SMB setup creates shares accessible to the
installing administrator, without changing Windows accounts or existing share
permissions. On a standalone host the explicit access commands can configure
the role permissions and accounts for you:

```powershell
laoban admin worker access setup
laoban admin worker access status
laoban admin worker access add worker01
```

On the worker run elevated `laoban admin worker setup --access worker01` and
enter the same Windows passwords as on the host. The setup uses local Windows
service logons, not user sign-in, drive mappings or a Laoban password store.
If a worker was already authorised, the host add command retains its passwords.
Use a distinct access name and passwords per machine. To revoke access after
stopping the worker, run `laoban admin worker access remove worker01 --confirm`
on the host; existing authenticated SMB sessions may need to be disconnected.

Configure access using your existing Windows administration tools or identity
infrastructure. These are the filesystem permissions required:

| Path on the host | Worker service | Manager service |
| --- | --- | --- |
| worker-communication | Read, create, rename, delete | Read, create, rename, delete |
| worker-management | No access | Read/traverse |
| worker-management/managers | No access | Read, create, rename, delete |
| worker-management/trust | No access | Read only |

Only host administrators should be able to modify the trust folder and its
parents. Keep the host signing keys outside both shares. Do not enable guest
SMB or grant broad access to bypass errors.

The default Windows service identities are NetworkService (worker) and
LocalSystem (manager). Windows may present the same machine identity on the
network for both, or neither may authenticate on a standalone workgroup PC.
If the defaults cannot provide the required access separation, configure
appropriate service logon identities using Windows Services and your existing
Windows authentication infrastructure. They must also have the local
permissions needed for their respective services. Signing in interactively
or mapping a drive in your shell does not prove service access.

The service processes test actual file access and report the current identity,
path, failing operation and native error. On the worker:

```powershell
laoban admin worker service-status
```

Correct the Windows access, then rerun the same worker installation command.
The explicit workgroup access path only creates or repairs its dedicated
accounts. It does not take ownership of unrelated existing Windows accounts,
remove old credentials or weaken Windows network policy.
For an older managed service installation, use
`laoban admin worker uninstall-service` from elevated PowerShell to drain and
uninstall it, then archive the old `C:\ProgramData\LaobanWorker` directory
before rerunning the one-line installer. This ensures the independent manager
is also replaced; this is only needed for incompatible legacy installations
or an intentional replacement of an established manager, not for a failed
filesystem-only setup. Keep the
archive protected because older releases may have stored credentials.

From the worker, if the host cannot be reached:

```powershell
Test-NetConnection -ComputerName HOST -Port 445
```

Replace HOST with the development PC name. Rerun the worker bootstrap after
fixing access; it remembers the share once selected.

## Confirm the worker works

On the development PC, in a project checkout:

```powershell
laoban.cmd admin worker list
laoban.cmd pwd --worker
laoban.cmd check --worker
```

Use pwd only if your project defines it. From a Laoban development checkout,
use `pnpm laoban` in place of `laoban.cmd`. An explicit machine-local
`workers.directory` overrides SMB host discovery. Use
`laoban.cmd admin worker log <name>` for retained console output or
`laoban.cmd serve` for read-only worker inspection.

On the worker, use administrator PowerShell:

```powershell
laoban admin worker service-status
```

Open Windows Services (services.msc): the display names are Laoban worker
and Laoban manager followed by the computer name. Logs are beneath
`C:\ProgramData\LaobanWorker\services`, in the individual service's logs
directory. Access status distinguishes the execution and management identities.

On the development PC:

```powershell
laoban admin worker manager list
laoban admin worker manager diagnostics worker1
laoban admin worker manager restart worker1
laoban admin worker manager update --all --version '2.4.5'
```

Replace the example name and version with the observed worker name and the
published version you intend to run. The manager handles safe version
staging, draining, recovery and worker startup. The same worker installer
also updates its installed worker release without implicitly downgrading it.

**Native Windows acceptance:** first verify both services start, both
heartbeats appear, and a remote check passes. Reboot without signing in,
verify both registrations again, run another check, test restart and update,
and rerun the installer. Do not treat the installer unit tests as proof of
these native operations.

<script src="{{ '/assets/worker-copy.js' | relative_url }}" defer></script>
