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
Windows access is administered separately; Laoban creates no users or groups.
If needed, [check share access](worker-troubleshooting.html#share-access).

### Each worker PC

```powershell
irm https://laoban.dev/worker.ps1 | iex
```

Installs the tools, asks for the development PC name, and installs and verifies
the Laoban Worker and Laoban Manager Windows services. Both run without sign-in.
If access fails, setup identifies the service, filesystem operation and path.
Correct Windows permissions separately, then rerun the same command. Laoban
never asks for or stores Windows credentials.
Already installed? Run the same command to upgrade and repair a filesystem-only
installation, including an incomplete installation. See troubleshooting for
migrating older managed services.

Use a trusted private network and run only scripts from a source you trust.
[Inspect the installer scripts or troubleshoot](worker-troubleshooting.html).
[Advanced service administration](worker-administration.html).

<script src="{{ '/assets/worker-copy.js' | relative_url }}" defer></script>
