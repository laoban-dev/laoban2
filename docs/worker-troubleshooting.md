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
exact installed Laoban version. The manager drains accepted jobs before upgrading the worker release. An old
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

The host network must be Private and trusted. The firewall rule is scoped to
the Private profile and local subnet. Windows controls authentication; Laoban
uses the **Laoban Workers** and **Laoban Managers** local groups on the host.
Grant existing, restricted Windows identities (not administrator accounts) from
an elevated terminal on the host:

```powershell
laoban admin smb grant 'DEVPC\worker1-exec' --role worker
laoban admin smb grant 'DEVPC\worker1-mgr' --role manager
```

For standalone workgroup PCs without suitable identities, create distinct
restricted Windows accounts on the **host** with a Windows password prompt:

```powershell
laoban admin smb grant worker1-exec --role worker --create
laoban admin smb grant worker1-mgr --role manager --create
```

Choose account names per PC; no matching interactive Windows logins are needed.
The role command does not retain passwords. On the worker use the hosted
one-line installer. When prompted, enter the corresponding host Windows
identity (for example DEVPC\worker1-exec or DEVPC\worker1-mgr), not your
administrator login. If the service already has Windows authentication, no
credential is needed. Optional credentials are Windows DPAPI-protected on the
worker with role-specific local ACLs, not stored as plaintext configuration.
They are not a Laoban-wide pool password.

The worker identity must not be able to read the management share. The
manager has access to execution and management, including read-only signed
pool trust material. All managers in this pool are trusted peers; the
existing common evidence signing key remains protected from execution jobs.
For domain installations where both built-in service identities map to the
same computer account, supply distinct authorised Windows network credentials
or arrange equivalent separate service access through infrastructure.

Change group membership on the host to correct authorisation. To change an
existing worker's Windows credentials, run on the worker in administrator
PowerShell:

```powershell
laoban admin smb connect worker
laoban admin smb connect manager
```

Supply only the role that needs repair. If an old connection is still active,
drain/restart the affected service to apply the new credentials, then rerun
worker setup. Removing a Windows identity from its host group revokes its role
after the Windows authentication session is refreshed.
Never enable guest SMB to work around permissions.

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
