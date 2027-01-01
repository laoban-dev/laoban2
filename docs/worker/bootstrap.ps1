# The three public entry points share this orchestration script.
[CmdletBinding()]
param(
    [ValidateSet('Install','Host','Worker')][string]$Mode = 'Install',
    [switch]$ElevatedPhase
)

function Test-BootstrapAdministrator {
    $principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-BootstrapScript([string]$Name) {
    $uri = "https://laoban.dev/worker/$Name.ps1"
    $source = Invoke-RestMethod -Uri $uri -MaximumRedirection 0 -ErrorAction Stop
    return [ScriptBlock]::Create([string]$source)
}

function Update-BootstrapPath {
    # Refresh the original user's shell after an elevated child installs tools.
    $bin = Join-Path $env:ProgramFiles 'LaobanTools\node_modules\.bin'
    $paths = $bin + ';' + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' +
        [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path
    $env:Path = ($paths.Split(';') | Where-Object { $_ } | Select-Object -Unique) -join ';'
    foreach ($name in @('laoban','pnpm')) {
        $resolved = Get-Command $name -ErrorAction Stop
        if ($resolved.Source -ne (Join-Path $bin "$name.cmd")) {
            throw "The installed $name command is shadowed by $($resolved.Source). Expected $name.cmd in $bin."
        }
    }
}

function Invoke-BootstrapLaoban([string[]]$Arguments) {
    $cli = Join-Path $env:ProgramFiles 'LaobanTools\node_modules\.bin\laoban.cmd'
    if (-not (Test-Path -LiteralPath $cli)) { throw 'Laoban installation is incomplete. Rerun this installer.' }
    & $cli @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Laoban $($Arguments -join ' ') failed (exit $LASTEXITCODE)." }
}

function Invoke-BootstrapElevated([string]$Action) {
    # Re-fetch a fixed HTTPS endpoint in the elevated process. Do not run
    # a script from the original user's writable temporary directory as admin.
    if ($Action -notin @('Install','Host')) { throw 'Only installation and host setup require elevation.' }
    $command = @"
try {
    `$ProgressPreference = 'SilentlyContinue'
    `$ErrorActionPreference = 'Stop'
    & ([ScriptBlock]::Create([string](Invoke-RestMethod -Uri 'https://laoban.dev/worker/bootstrap.ps1' -MaximumRedirection 0 -ErrorAction Stop))) -Mode $Action -ElevatedPhase
    exit 0
} catch {
    Write-Host `$_.Exception.Message -ForegroundColor Red
    Read-Host 'Press Enter to close this window'
    exit 1
}
"@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $result = Start-Process -FilePath $powershell -ArgumentList '-NoProfile','-EncodedCommand',$encoded -Verb RunAs -WorkingDirectory $env:SystemRoot -Wait -PassThru -ErrorAction Stop
    if ($result.ExitCode -ne 0) { throw "Installation or host setup failed (exit $($result.ExitCode)). See the elevated window for details; retry after resolving the problem." }
}

function Invoke-LaobanBootstrap([string]$Action,[bool]$IsElevatedPhase = $false) {
    $administrator = Test-BootstrapAdministrator
    if ($IsElevatedPhase -and (-not $administrator -or $Action -eq 'Worker')) {
        throw 'Invalid elevated installation phase.'
    }
    if ($Action -eq 'Worker' -and $administrator) {
        throw 'Run the worker installer in normal PowerShell, not as Administrator. It will request elevation for the tools only.'
    }
    if ($administrator) {
        & (Get-BootstrapScript 'install-laoban')
        Update-BootstrapPath
        if ($Action -eq 'Host') {
            Invoke-BootstrapLaoban @('admin','smb','setup')
        }
        return
    }
    # Host setup runs with the installer in the elevated child; worker setup
    # deliberately runs only after returning to the original Windows identity.
    $elevatedAction = if ($Action -eq 'Host') { 'Host' } else { 'Install' }
    Invoke-BootstrapElevated $elevatedAction
    Update-BootstrapPath
    if ($Action -eq 'Host') { Write-Host "Worker share host ready: $env:COMPUTERNAME" }
    if ($Action -eq 'Install') { Write-Host 'Laoban installed and ready to use in this PowerShell window.' }
    if ($Action -eq 'Worker') {
        $helpText = Invoke-BootstrapLaoban @('admin','worker','setup','--help') | Out-String
        if ($helpText -notmatch 'Windows sign-in') {
            throw 'The available Laoban release does not yet support Windows sign-in worker setup. On the development PC, publish the new Laoban release. Then on this PC run: irm https://laoban.dev/worker.ps1 | iex . No separate npm install is needed.'
        }
        Invoke-BootstrapLaoban @('admin','worker','setup')
    }
}

# Dot sourcing is for tests and inspectable local use; the entry points invoke
# this script in its own scope without changing execution policy.
if ($MyInvocation.InvocationName -ne '.') {
    $ProgressPreference = 'SilentlyContinue'
    $ErrorActionPreference = 'Stop'
    Invoke-LaobanBootstrap $Mode ([bool]$ElevatedPhase)
}
