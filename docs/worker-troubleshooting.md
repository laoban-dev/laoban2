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
exact installed Laoban version. If a worker is running, drain it using
`laoban admin worker stop <registration-id>` on the development PC before
upgrading. The installer does not interrupt running jobs.
Do not use a separate global npm installation to upgrade Laoban.
If you need to use npm independently in PowerShell, use `npm.cmd`; this avoids
the blocked npm PowerShell shim without changing execution policy.

If winget is missing, install or update Microsoft's App Installer. Laoban
requires Node 24.7 or later. If an existing installation predates sign-in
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
the Private profile and local subnet. If the worker reports access denied,
open `\\HOST\worker-communication` in File Explorer as the same Windows
user who will run jobs. Windows handles authentication; Laoban creates no
worker account or credential file for normal setup. Never enable guest SMB
to work around permissions.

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

On the worker, the log is `%USERPROFILE%\.laoban\login-worker.log` and the
scheduled task is named Laoban Worker followed by the Windows user SID.
The worker runs while the PC is locked but requires sign-in after reboot.
To stop it gracefully, use `laoban admin worker stop <registration-id>`
on the host. Rerun setup to start it again. Drain accepted jobs before
signing out or removing the task.

<script src="{{ '/assets/worker-copy.js' | relative_url }}" defer></script>
