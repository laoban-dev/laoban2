# Install the ordinary Laoban CLI and toolchain, independently of worker setup.
[CmdletBinding()]
param(
    [ValidatePattern('^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')][Alias('LaobanVersion')][string]$InstallerLaobanVersion,
    [ValidatePattern('^\d+\.\d+\.\d+$')][Alias('PnpmVersion')][string]$InstallerPnpmVersion = '12.30.1'
)
function Assert-LaobanAdministrator {
    Write-Host 'Checking Windows administrator privileges'
    $principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Write-Host 'Windows administrator privileges: no'
        throw 'This command requires administrator privileges. Run PowerShell as Administrator, then retry. No changes were made.'
    }
    Write-Host 'Windows administrator privileges: yes'
}
function Invoke-Checked([string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable returned $LASTEXITCODE" }
}
# WinGet draws a rotating progress bar using terminal control sequences.
# Keep that out of redirected/host output, but surface diagnostics on failure.
function Invoke-QuietWinget([string[]]$Arguments) {
    $directory = Join-Path ([IO.Path]::GetTempPath()) ('laoban-winget-' + [Guid]::NewGuid())
    New-Item -ItemType Directory -Path $directory | Out-Null
    try {
        $stdout = Join-Path $directory 'stdout.txt'
        $stderr = Join-Path $directory 'stderr.txt'
        $result = Start-Process -FilePath 'winget.exe' -ArgumentList $Arguments -NoNewWindow -Wait -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
        if ($result.ExitCode -ne 0) {
            $diagnostic = (Get-Content -LiteralPath @($stdout,$stderr) -Tail 12 -ErrorAction SilentlyContinue) -join "`n"
            $diagnostic = $diagnostic -replace '\x1b\[[0-?]*[ -/]*[@-~]','' -replace '[\x00-\x09\x0b-\x1f\x7f]',''
            throw "winget.exe returned $($result.ExitCode). $diagnostic"
        }
    } finally {
        Remove-Item -LiteralPath $directory -Recurse -Force -ErrorAction SilentlyContinue
    }
}
# npm installs both .cmd and .ps1 entry points. PowerShell prefers the latter,
# even when scripts are disabled. Keep the command shims in our owned prefix
# and remove only the two redundant generated PowerShell shims.
function Enable-LaobanCommandShims([string]$Bin) {
    foreach ($name in @('laoban','pnpm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Bin "$name.cmd") -PathType Leaf)) {
            throw "Missing installed command: $name.cmd"
        }
    }
    foreach ($name in @('laoban','pnpm')) {
        $shim = Join-Path $Bin "$name.ps1"
        if (Test-Path -LiteralPath $shim) {
            Remove-Item -LiteralPath $shim -Force
        }
    }
}
function Prepend-LaobanPath([string]$Bin,[string]$Path) {
    return (@($Bin) + @($Path.Split(';') | Where-Object { $_ -and $_ -ne $Bin })) -join ';'
}
function Write-JsonOnce([string]$Path, $Value) {
    $json = ConvertTo-Json $Value -Depth 8
    if (Test-Path -LiteralPath $Path) {
        $existing = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json | ConvertTo-Json -Depth 8
        if ($existing -ne $json) { throw "Existing configuration differs: $Path. Review it manually." }
        return
    }
    [IO.File]::WriteAllText($Path, $json + "`n", [Text.UTF8Encoding]::new($false))
}
function Get-LaobanPrerequisites {
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $git = (Get-Command git.exe -ErrorAction Stop).Source
    $npmCli = Join-Path (Split-Path $node) 'node_modules\npm\bin\npm-cli.js'
    if (-not (Test-Path -LiteralPath $npmCli)) { throw 'Node installation must include npm.' }
    $nodeVersion = & $node -p 'process.versions.node'
    if ($LASTEXITCODE -ne 0 -or [version]$nodeVersion -lt [version]'24.7.0') { throw 'Laoban requires Node 24.7 or later.' }
    return [ordered]@{node=$node;git=$git;npmCli=$npmCli}
}
function Install-LaobanPrerequisites {
    foreach ($tool in @(@{command='node.exe';id='OpenJS.NodeJS.LTS'},@{command='git.exe';id='Git.Git'})) {
        if (-not (Get-Command $tool.command -ErrorAction SilentlyContinue)) {
            # These packages are in the WinGet community repository, not the
            # Microsoft Store. Do not search unrelated sources (or bypass TLS).
            $arguments = @('install','--id',$tool.id,'--exact','--source','winget','--scope','machine','--silent','--accept-package-agreements','--accept-source-agreements')
            Write-Host ('Installing ' + $tool.id + ': winget.exe ' + ($arguments -join ' '))
            try {
                Invoke-QuietWinget $arguments
                Write-Host "$($tool.id) installed."
            } catch {
                throw "Installing $($tool.id) from WinGet failed: $($_.Exception.Message). Resolve the reported WinGet error and retry the same Laoban installer command."
            }
            $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
        }
    }
    Get-LaobanPrerequisites
}
function Install-Pinned([string]$Package,[string]$Version,[string]$Prefix,$Toolchain) {
    $manifest = Join-Path $Prefix ("node_modules\" + $Package.Replace('/','\') + '\package.json')
    if (-not (Test-Path -LiteralPath $manifest)) {
        New-Item -ItemType Directory -Path $Prefix -Force | Out-Null
        Invoke-Checked $Toolchain.node @($Toolchain.npmCli,'install','--prefix',$Prefix,'--registry=https://registry.npmjs.org/','--ignore-scripts','--no-audit','--no-fund','--no-progress','--color=false','--save-exact',"$Package@$Version") | Out-Host
    }
    $data = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
    if ($data.name -ne $Package -or $data.version -ne $Version) { throw "Installed package differs: $Package" }
    return $data
}

# Prefer the previous installation, then a published
# Laoban 2 worker release. Never install Laoban 1 or a mutable tag as a version.
function Get-InstallerVersion([string]$Version,[string]$Prefix,$Toolchain) {
    if ($Version) { return $Version }
    foreach ($path in @((Join-Path $Prefix 'installation.json'))) {
        if (Test-Path -LiteralPath $path) {
            $value = (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json).laobanVersion
            if ($value -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') { throw "Invalid pinned Laoban version in $path" }
            return $value
        }
    }
    $tags = Invoke-Checked $Toolchain.node @($Toolchain.npmCli,'view','laoban','dist-tags','--json','--registry=https://registry.npmjs.org/') | Out-String | ConvertFrom-Json
    foreach ($tag in @('latest','next','rc','beta','alpha')) {
        $candidate = $tags.$tag
        if ($candidate -match '^2\.(?:[4-9]|[1-9]\d+)\.\d+(-[0-9A-Za-z.-]+)?$') { return $candidate }
    }
    throw 'No published Laoban 2.4+ worker release found; publish Laoban first.'
}
function Install-LaobanCli([string]$Version,[string]$Pnpm) {
    $principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run in an elevated terminal.' }
    $toolchain = Install-LaobanPrerequisites
    $prefix = Join-Path $env:ProgramFiles 'LaobanTools'
    if ((Test-Path -LiteralPath $prefix) -and (Get-ChildItem -LiteralPath $prefix -Force | Select-Object -First 1) -and -not (Test-Path -LiteralPath (Join-Path $prefix 'installation.json'))) {
        throw 'Refusing to adopt an unrelated nonempty LaobanTools directory.'
    }
    $Version = Get-InstallerVersion $Version $prefix $toolchain
    Write-Host "Installing Laoban $Version and pnpm $Pnpm"
    New-Item -ItemType Directory -Path $prefix -Force | Out-Null
    if ((Get-Item -LiteralPath $prefix).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Installation directory cannot be a reparse point.' }
    Invoke-Checked icacls.exe @($prefix,'/inheritance:r','/grant:r','*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F','*S-1-5-32-545:(OI)(CI)RX')
    Write-JsonOnce (Join-Path $prefix 'installation.json') ([ordered]@{laobanVersion=$Version;pnpmVersion=$Pnpm})
    $null = Install-Pinned 'pnpm' $Pnpm $prefix $toolchain
    $null = Install-Pinned 'laoban' $Version $prefix $toolchain
    $bin = Join-Path $prefix 'node_modules\.bin'
    Enable-LaobanCommandShims $bin
    $machinePath = [Environment]::GetEnvironmentVariable('Path','Machine')
    $newPath = Prepend-LaobanPath $bin $machinePath
    if ($newPath -ne $machinePath) {
        [Environment]::SetEnvironmentVariable('Path',$newPath,'Machine')
    }
    $env:Path = Prepend-LaobanPath $bin $env:Path
    Write-Host "Laoban $Version and pnpm $Pnpm installed. Ready to use in this PowerShell window."
}
# Dot-sourcing exposes the shared functions only. The compatibility worker
# installer can provision missing prerequisites without installing a dev CLI.
if ($MyInvocation.InvocationName -ne '.') {
    $ProgressPreference = 'SilentlyContinue'
    $ErrorActionPreference = 'Stop'
    Assert-LaobanAdministrator
    Install-LaobanCli $InstallerLaobanVersion $InstallerPnpmVersion
}
