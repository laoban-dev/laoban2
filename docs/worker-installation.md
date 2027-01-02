---
title: Install Laoban on Windows
layout: default
---

[Laoban home](index.html)

# Install Laoban on Windows

On a fresh 64-bit Windows PC, open **normal Windows PowerShell** and copy the one
command you need. Approve the Windows administrator prompt if asked.

### Just Laoban

```powershell
irm https://laoban.dev/install.ps1 | iex
```

Installs Node.js (with npm), Git, pnpm and Laoban.

### Development PC / share host (once)

```powershell
irm https://laoban.dev/host.ps1 | iex
```

Installs the tools, creates the shared filesystem and initialises manager control.
No Windows users or groups are created by this command.

### Authorise each standalone worker (on the development PC)

Open **administrator PowerShell** and run:

```powershell
laoban admin worker access add worker01
```

Choose two different strong Windows passwords at the hidden prompts. Keep them
for the worker PC. This command also prepares or repairs the host's two role
groups and SMB/folder permissions, so it works after a partial host setup.
Use a different access name (e.g. `worker02`) and different passwords for each PC.
The accounts are standard local accounts on the host, not administrators.
Windows owns their passwords; Laoban does not copy or store credentials.
The dedicated service passwords do not expire automatically; rotate them under
your Windows administration policy. On a domain, use your existing identities
instead and skip this step.

### Each worker PC

```powershell
irm https://laoban.dev/worker.ps1 | iex
```

Enter the development PC name (once), the authorised access name, then the
same two passwords chosen on the host. Setup creates the corresponding local
service accounts, configures the Windows services, and verifies share access
and registration as the actual service identities. The manager is locally
privileged to control services; the worker is not. Press Enter at the access
name prompt instead if Windows service identities are managed externally.
Both services run without sign-in. On an already installed worker, rerun the
same installer to upgrade or repair, or use elevated PowerShell:

```powershell
laoban admin worker setup --access worker01
```

On the development PC, confirm the worker and manager appear:

```powershell
laoban admin worker list
laoban admin worker manager list
```

In the Laoban development checkout, verify real execution of committed source:

```powershell
pnpm laoban pwd --worker
```

The result must show worker checkout paths, not the development checkout.
Restart the worker PC and confirm both registrations return without signing in
before treating the installation as complete.
If setup fails, it identifies the service, identity, filesystem operation and
path. Use [troubleshooting](worker-troubleshooting.html#share-access) rather
than opening shares to everyone.

Use a trusted private network and run only scripts from a source you trust.
[Inspect the installer scripts or troubleshoot](worker-troubleshooting.html).
[Advanced service administration](worker-administration.html).

<script src="{{ '/assets/worker-copy.js' | relative_url }}" defer></script>
