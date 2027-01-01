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

Installs the tools and sets up the shared filesystem.

### Each worker PC

```powershell
irm https://laoban.dev/worker.ps1 | iex
```

Installs the tools, asks for the development PC name and starts a worker.
It starts again at Windows sign-in. No enrolment or Laoban-managed password.
Already installed? Run the same command to upgrade and repair the installation.

Use a trusted private network and run only scripts from a source you trust.
[Inspect the installer scripts or troubleshoot](worker-troubleshooting.html).
[Advanced service administration](worker-administration.html).

<script src="{{ '/assets/worker-copy.js' | relative_url }}" defer></script>
