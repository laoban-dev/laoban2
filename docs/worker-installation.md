---
title: Install a Windows worker
layout: default
---

[Laoban home](index.html)

# Install a Windows worker

Start with a fresh 64-bit Windows PC. No Node.js, npm, Git, pnpm, Laoban,
repository checkout or manually configured Windows service is required on
the worker. Follow **Part A once on the development PC** (the share host),
then **Part B on each worker PC**. Establish the first worker before adding
the others.

Use an administrator account, a trusted private LAN and published releases
of Laoban 2 and its worker manager containing these commands. Laoban selects
and records the releases automatically. The installer needs access to the
Windows Package Manager (winget), npm registry and the WinSW release
download. If winget is missing, install or update Microsoft's App Installer
first. Do not enable SMB1 or guest access.

Copy one command block at a time into **Windows PowerShell**. Check each
result before continuing. `laoban.cmd` and `pnpm.cmd` are the Windows npm
command shims; using them explicitly avoids PowerShell selecting a
`.ps1` shim.

## Part A — On the development PC (once per pool)

### A1. Open an administrator PowerShell

From Start, search for **Windows PowerShell**, right-click and select
**Run as administrator**. Check the current token and network profile:

```powershell
([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Get-NetConnectionProfile
```

The first command must return `True`. The connection used for the worker
LAN must have the **Private** network profile. If it is Public, only change
it using Windows network settings if you know and trust this network.
Laoban will not change the network profile or open its firewall to public
networks.

### A2. Install Node, npm, Git, pnpm and Laoban

Skip this step if the share host already has an appropriate Laoban 2 CLI and toolchain.

Download the [ordinary installation script](worker/install-laoban.ps1)
directly from these GitHub Pages into a local folder:

```powershell
$installerDir = Join-Path $env:LOCALAPPDATA 'LaobanInstaller'
New-Item -ItemType Directory -Force -Path $installerDir | Out-Null
Set-Location -LiteralPath $installerDir -ErrorAction Stop
Invoke-WebRequest -UseBasicParsing -Uri '{{ "/worker/install-laoban.ps1" | absolute_url }}' -OutFile '.\install-laoban.ps1'
```

Review the downloaded script before running it. If Windows blocks it
because it was downloaded, and you have verified the source and your
organisation permits it, you can unblock this specific approved file
with `Unblock-File -LiteralPath .\install-laoban.ps1`. Do not disable
PowerShell's execution policy for the machine.

Run the installer without arguments:

```powershell
.\install-laoban.ps1
```

The script installs missing Node.js/npm and Git with winget, requires
Node.js 24.7 or later, and installs the pinned pnpm and ordinary CLI under
`%ProgramFiles%\LaobanTools`. It does not install worker services or create
SMB shares.

Close and reopen an elevated PowerShell so it has the new machine PATH.
Verify:

```powershell
node --version
npm.cmd --version
git --version
pnpm.cmd --version
laoban.cmd --help
```

If you use a Laoban development checkout on this PC instead, run the
following **host** Laoban commands from that checkout using
`pnpm laoban` instead of `laoban.cmd`. You still need published packages
for the worker PCs.

### A3. Preview and create the shared filesystem

```powershell
laoban.cmd admin smb setup --dry-run
```

Review the administrator check, directories, encrypted SMB shares and
firewall rule. This command changes nothing. If it reports that elevation
is missing, reopen PowerShell as administrator.

```powershell
laoban.cmd admin smb setup
```

```powershell
laoban.cmd admin smb status
```

Expect `initialized`, `active`, `communication`, `management` and
`firewall` to be true. The local directories are under
`%ProgramData%\LaobanPool`; the two shares are
`\\HOST\worker-communication` and `\\HOST\worker-management`, where
HOST is this PC's computer name. The firewall allows inbound TCP 445
on the Private profile from the local subnet only.

If setup fails, read the reported failing operation and PowerShell error.
Correct the cause and retry; an empty directory left by a failed setup
does not need to be deleted. Never delete an existing pool containing data.

### A4. Give the worker services access (Windows workgroup only)

If your machines already have a domain/service identity with Modify access
to the communication share, skip this step. For a typical fleet of home or
office workgroup PCs, run once:

```powershell
laoban.cmd admin smb access
```

This creates or reuses one restricted local SMB account for the fleet. It
can write to the communication share, not the management share or other
administrative resources. It does not have administrator privileges. The
command prints the username and the path of its protected credential file.
On the host, view the password privately in elevated PowerShell:

```powershell
Get-Content (Join-Path $env:ProgramData 'LaobanPool\worker-access.json')
```

Do not paste the password into commands, chat, logs or either share. Enter
it when prompted on each worker. The same account can be used for all six
PCs; there is no individual enrolment, signing-key transfer or installation
bundle. Only grant share access to trusted worker machines: they execute
committed project code and can read and write job data.

## Part B — On each fresh worker PC

### B1. Open administrator PowerShell and check connectivity

```powershell
$shareHost = Read-Host 'Computer name of development PC'
Test-NetConnection -ComputerName $shareHost -Port 445
```

Expect `TcpTestSucceeded : True`. This checks connectivity, not service
authentication.

### B2. Install the ordinary toolchain

Download and review the installer as in A2, then run it:

```powershell
.\install-laoban.ps1
```

Check `node --version`, `git --version` and `laoban.cmd --help`.
Use published releases containing direct worker setup, including the
matching worker-manager package.

### B3. Install and start the worker

On a Windows workgroup, paste:

```powershell
$shareHost = Read-Host 'Computer name of development PC'
$smbUser = Read-Host 'Worker SMB username printed by admin smb access (HOST\user)'
laoban.cmd admin worker setup --directory "\\$shareHost\worker-communication" --smb-user $smbUser
```

Enter the shared password at the secure prompt. If the services already
have access through Windows authentication, omit `--smb-user`:

```powershell
laoban.cmd admin worker setup --directory "\\$shareHost\worker-communication"
```

The worker uses its computer name by default. To choose a name, add
`--name worker1`. Setup selects versions and the pinned WinSW checksum,
installs the two services, and waits for the matching worker registration.
The local manager supervises and restarts the worker automatically. It
keeps privileged management local, separate from the execution share.

Check local services:

```powershell
laoban.cmd admin worker service-status
```

Both services should be running. If registration fails, inspect the
reported error and the WinSW logs under
`%ProgramData%\LaobanWorker\services`. Do not enable guest SMB or
disable Windows security policy to work around a failure.

## Part C — Check from the development PC

From a Laoban project checkout:

```powershell
laoban.cmd admin worker list
laoban.cmd pwd --worker
laoban.cmd check --worker
```

Use `pwd` only if the project defines it. Expect an idle worker, then a
successful job with the committed revision. Inspect its retained log using
`laoban.cmd admin worker log <name>` (substitute the displayed worker
name). An explicit runtime `workers.directory` takes precedence over the
automatically discovered local SMB communication directory.

Reboot the first worker and repeat the above checks before relying on
unattended execution. Repeat Part B on each of your remaining PCs. There
is nothing further to create on the host. When all six are idle, Laoban
can dispatch jobs to them. Set `workers.dispatch: true` in the
machine-local runtime configuration to opt in, or use `--worker` per
script.

## Service administration

New direct installations keep management commands on the worker PC;
ordinary dispatch, registration, logs and heartbeat diagnostics operate
from the development PC. The manager's privileged control and evidence
keys are generated locally, not exchanged with the execution pool.
Existing signed remote manager installations remain supported. On each worker PC, use elevated PowerShell:

```powershell
laoban.cmd admin worker service-status
laoban.cmd admin worker restart-service
laoban.cmd admin worker stop-service
laoban.cmd admin worker start-service
```

<script src="{{ '/assets/worker-copy.js' | relative_url }}" defer></script>
