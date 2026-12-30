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

Use an administrator account, a trusted private LAN and exact published
releases of Laoban 2 and `@laoban/worker-manager` that include the managed
worker commands documented here. The installer needs access to the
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

Enter the exact **published** Laoban release you intend to install when
prompted (not `latest` and not the version of an unpublished checkout):

```powershell
$LaobanVersion = Read-Host 'Exact published Laoban version'
.\install-laoban.ps1 -LaobanVersion $LaobanVersion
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

### A4. Initialise worker trust and pin the releases

Choose exact published versions of Laoban and the independent manager.
Obtain a trusted SHA-256 digest (64 hexadecimal characters) for the
[WinSW 2.12.0 x64 executable](https://github.com/winsw/winsw/releases/tag/v2.12.0)
from your approved release verification process. Do not use a checksum
calculated from an unverified download as proof of its authenticity.

The following prompts are answered **once**, on the share host:

```powershell
$LaobanVersion = Read-Host 'Exact published worker Laoban version'
$ManagerVersion = Read-Host 'Exact published @laoban/worker-manager version'
$WinSwSha256 = Read-Host 'Independently verified WinSW 2.12.0 x64 SHA256'
laoban.cmd admin worker pool init --laoban-version $LaobanVersion --manager-version $ManagerVersion --winsw-sha256 $WinSwSha256
```

```powershell
laoban.cmd admin worker pool status
```

Expect the pool to be active, both shares and firewall ready, and
`keys: true`. Pool init also creates the signing keys and remembers the
exact releases; subsequent enrolments reuse them.

### A5. Enrol the first worker

```powershell
laoban.cmd admin worker pool enrol worker1
```

Laoban prints the protected enrolment directory on this PC. It contains
`enrolment.json`, companion signing keys and both installer scripts.
A unique pair of restricted SMB accounts is created for this worker.

Copy the **whole directory** to a local folder on the first worker PC
using trusted administrator-controlled media. Do not put it on either
worker share, in Git, in cloud sync or in email. It contains credentials
and private signing material; keep the copy accessible only to authorised
administrators. No password needs to be copied by hand.

## Part B — On each fresh worker PC

### B1. Open an administrator PowerShell and select the enrolment

Copy the directory produced in A5 to a protected local folder on the worker.
Open Windows PowerShell as administrator, then paste this block and enter
the full local directory path when prompted (without surrounding quotes):

```powershell
$enrolmentDir = Read-Host 'Full local enrolment directory'
Set-Location -LiteralPath $enrolmentDir -ErrorAction Stop
$enrolment = Get-Content -LiteralPath .\enrolment.json -Raw -ErrorAction Stop | ConvertFrom-Json
$LaobanVersion = $enrolment.laobanVersion
$shareHost = ($enrolment.communication -split '\\')[2]
Remove-Variable enrolment
Test-NetConnection -ComputerName $shareHost -Port 445
```

Expect `TcpTestSucceeded : True`. If it is false, check the host name,
network connection, Private network profile and the host's SMB status.
This is a connectivity check, not proof that the service identities can
authenticate. Do not print or share the enrolment JSON.

### B2. Install the ordinary toolchain

Use the trusted installer included in the host's enrolment directory
(the same script as the download in A2). Review its source before execution.
The required Laoban version is already read from the enrolment:

```powershell
.\install-laoban.ps1 -LaobanVersion $LaobanVersion
```

Open a new administrator PowerShell after this finishes. Verify the tools:

```powershell
node --version
npm.cmd --version
git --version
pnpm.cmd --version
laoban.cmd --help
```

### B3. Install and start the managed worker services

In the new elevated terminal, return to the enrolment directory and
execute the separate worker setup command:

```powershell
$enrolmentDir = Read-Host 'Full local enrolment directory'
Set-Location -LiteralPath $enrolmentDir -ErrorAction Stop
laoban.cmd admin worker setup --enrolment .\enrolment.json
```

This stages the pinned manager and worker release, verifies WinSW,
installs two Windows services, sets up service-specific SMB credentials
and confirms the matching worker registration. It does not provision the
SMB host or install the ordinary CLI. Do not run a separate foreground
worker or create services by hand.

Check the service state locally:

```powershell
laoban.cmd admin worker service-status --config (Join-Path $env:ProgramData 'LaobanWorker\manager.json')
```

Expect the manager and worker services to be running. If setup fails,
stop here and investigate the reported error. Local WinSW logs are under
`%ProgramData%\LaobanWorker\services`.

## Part C — Verify from the development PC

Run the following from a Laoban project checkout (not the enrolment folder).
An explicit runtime `workers.directory` overrides the initialized pool
default; update or remove that configuration if it points to an older pool.

```powershell
laoban.cmd admin worker list
laoban.cmd admin worker manager list
laoban.cmd admin worker manager diagnostics worker1
```

Expect an idle worker and a corresponding authenticated, online manager.
Run a configured script against the worker from a clean, committed project.
For a project with a check script:

```powershell
laoban.cmd check --worker
```

The script is offered to a worker; the worker checks out the committed
revision locally and returns session and revision evidence. If your
project also defines a `pwd` script, a quick smoke test is:

```powershell
laoban.cmd pwd --worker
```

You can inspect the retained remote console:

```powershell
laoban.cmd admin worker log worker1
```

Reboot the first worker PC and repeat the worker and manager list checks.
Only after the service starts successfully again, run additional real
project checks. Securely remove the temporary transfer copy after a
successful installation; keep the protected host enrolment record.

## Part D — Add the remaining five PCs

On the development PC, create a **different enrolment for each machine**:

```powershell
laoban.cmd admin worker pool enrol worker2
laoban.cmd admin worker pool enrol worker3
laoban.cmd admin worker pool enrol worker4
laoban.cmd admin worker pool enrol worker5
laoban.cmd admin worker pool enrol worker6
```

Repeat Part B for each PC using its own directory. Never reuse one
machine's credentials or enrolment on another PC. The SMB shares, pinned
versions and pool keys are shared; only the worker-specific identities
and enrolment are new.

Back on the development PC:

```powershell
laoban.cmd admin worker list
laoban.cmd admin worker manager list
```

The pool should show six idle workers when no jobs are running.
Dispatch stays local by default. Use `--worker` for a single script, or
set `workers.dispatch: true` in the project's machine-local
`.laoban/config.yaml` when you want worker dispatch by default.

## Everyday worker administration

Use these from the development PC, as needed (not as part of installation).

Restart a worker through its manager:

```powershell
laoban.cmd admin worker manager restart worker1
```

Stop and start are separate commands:

```powershell
laoban.cmd admin worker manager stop worker1
```

```powershell
laoban.cmd admin worker manager start worker1
```

For an update, choose a published exact new Laoban version. The manager
drains and verifies workers during the rolling update:

```powershell
$NewVersion = Read-Host 'Exact published new Laoban version'
laoban.cmd admin worker manager update --all --version $NewVersion
```

Start with a single worker for a new release if you have not yet verified
the update path. Managed worker recovery and real Windows service-context
authentication must be validated on the first machine before relying on
the fleet unattended.

<script src="{{ '/assets/worker-copy.js' | relative_url }}" defer></script>
