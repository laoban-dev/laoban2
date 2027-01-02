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
function Write-JsonOnce([string]$Path, $Value, [switch]$AllowManagerVersionChange) {
    $json = ConvertTo-Json $Value -Depth 8
    if (Test-Path -LiteralPath $Path) {
        $record = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
        if ((ConvertTo-Json $record -Depth 8) -eq $json) { return }
        if ($AllowManagerVersionChange -and $record.managerVersion -match '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$' -and
            (Select-NewerRelease $record.managerVersion $Value.managerVersion) -eq $Value.managerVersion) {
            $record.managerVersion = $Value.managerVersion
            if ((ConvertTo-Json $record -Depth 8) -eq $json) {
                Write-JsonReplacement $Path $json
                return
            }
        }
        throw "Existing configuration differs: $Path. Review it manually."
    }
    [IO.File]::WriteAllText($Path, $json + "`n", [Text.UTF8Encoding]::new($false))
}
function Write-JsonReplacement([string]$Path,[string]$Json) {
    $temporary = "$Path.$([Guid]::NewGuid()).tmp"
    try {
        [IO.File]::WriteAllText($temporary, $Json + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
        [IO.File]::Replace($temporary, $Path, [NullString]::Value)
    } finally {
        Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    }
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
function Install-Pinned([string]$Package,[string]$Version,[string]$Prefix,$Toolchain,[switch]$AllowUpgrade) {
    $manifest = Join-Path $Prefix ("node_modules\" + $Package.Replace('/','\') + '\package.json')
    $installed = if (Test-Path -LiteralPath $manifest) { Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json }
    if ($installed -and $installed.name -ne $Package) { throw "Installed package differs: $Package" }
    if (-not $installed -or ($AllowUpgrade -and $installed.version -ne $Version)) {
        New-Item -ItemType Directory -Path $Prefix -Force | Out-Null
        Invoke-Checked $Toolchain.node @($Toolchain.npmCli,'install','--prefix',$Prefix,'--registry=https://registry.npmjs.org/','--ignore-scripts','--no-audit','--no-fund','--no-progress','--color=false','--prefer-online','--save-exact',"$Package@$Version") | Out-Host
    }
    $data = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
    if ($data.name -ne $Package -or $data.version -ne $Version) { throw "Installed package differs: $Package" }
    return $data
}

# Resolve an exact published version, never install Laoban 1 or a mutable tag.
function Get-PublishedInstallerVersion($Toolchain) {
    $tags = Invoke-Checked $Toolchain.node @($Toolchain.npmCli,'view','laoban','dist-tags','--json','--prefer-online','--registry=https://registry.npmjs.org/') | Out-String | ConvertFrom-Json
    foreach ($tag in @('latest','next','rc','beta','alpha')) {
        $candidate = $tags.$tag
        if ($candidate -match '^2\.(?:[4-9]|[1-9]\d+)\.\d+(-[0-9A-Za-z.-]+)?$') { return $candidate }
    }
    throw 'No published Laoban 2.4+ worker release found. Publish the new release on your development PC, then retry the same installer command.'
}
function Read-InstallerState([string]$Prefix) {
    $path = Join-Path $Prefix 'installation.json'
    if (-not (Test-Path -LiteralPath $path)) { return }
    $state = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    if ($state.laobanVersion -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$' -or $state.pnpmVersion -notmatch '^\d+\.\d+\.\d+$') {
        throw "Invalid installation record in $path"
    }
    return $state
}
# Keep the ordinary installer current without changing the pinned legacy
# service provisioner. Never implicitly downgrade an installed release.
function Get-InstallerVersion([string]$Version,[string]$Prefix,$Toolchain,[switch]$Refresh) {
    if ($Version) { return $Version }
    $state = Read-InstallerState $Prefix
    if ($state -and -not $Refresh) { return $state.laobanVersion }
    $candidate = Get-PublishedInstallerVersion $Toolchain
    if (-not $state) { return $candidate }
    return Select-NewerRelease $state.laobanVersion $candidate
}
function Select-NewerRelease([string]$old,[string]$candidate) {
    $oldCore = [version]($old.Split('-')[0])
    $newCore = [version]($candidate.Split('-')[0])
    if ($newCore -gt $oldCore -or ($newCore -eq $oldCore -and $old.Contains('-') -and -not $candidate.Contains('-'))) { return $candidate }
    return $old
}
function Assert-InstallerNotRunning([string]$Prefix) {
    $running = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($Prefix, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
    if ($running) {
        throw 'Laoban is running from this installation. On the development PC, use laoban admin worker list and laoban admin worker stop <registration-id> to drain the worker, or close the running Laoban command, then retry this same installer command.'
    }
}
function Write-InstallerState([string]$Prefix,[string]$Version,[string]$Pnpm) {
    $path = Join-Path $Prefix 'installation.json'
    $state = [ordered]@{laobanVersion=$Version;pnpmVersion=$Pnpm}
    if (-not (Test-Path -LiteralPath $path)) { Write-JsonOnce $path $state; return }
    $previous = Read-InstallerState $Prefix
    if ($previous.laobanVersion -eq $Version -and $previous.pnpmVersion -eq $Pnpm) { return }
    Write-JsonReplacement $path (ConvertTo-Json $state -Depth 8)
}
# A completed upgrade advances the installation record only after the exact
# package and command shims have been verified. Interrupted upgrades are retryable.
function Install-OrdinaryPackages([string]$Version,[string]$Pnpm,[string]$Prefix,$Toolchain) {
    $state = Read-InstallerState $Prefix
    $manifest = Join-Path $Prefix 'node_modules\laoban\package.json'
    $installed = if (Test-Path -LiteralPath $manifest) { Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json }
    if ($state -and ($state.laobanVersion -ne $Version -or $installed.version -ne $Version -or -not (Test-Path -LiteralPath (Join-Path $Prefix 'node_modules\pnpm\package.json')))) {
        Assert-InstallerNotRunning $Prefix
    }
    if (-not $state) { Write-InstallerState $Prefix $Version $Pnpm }
    $null = Install-Pinned 'pnpm' $Pnpm $Prefix $Toolchain
    $null = Install-Pinned 'laoban' $Version $Prefix $Toolchain -AllowUpgrade
    Enable-LaobanCommandShims (Join-Path $Prefix 'node_modules\.bin')
    Write-InstallerState $Prefix $Version $Pnpm
}
function Install-LaobanCli([string]$Version,[string]$Pnpm) {
    $principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run in an elevated terminal.' }
    $toolchain = Install-LaobanPrerequisites
    $prefix = Join-Path $env:ProgramFiles 'LaobanTools'
    if ((Test-Path -LiteralPath $prefix) -and (Get-ChildItem -LiteralPath $prefix -Force | Select-Object -First 1) -and -not (Test-Path -LiteralPath (Join-Path $prefix 'installation.json'))) {
        throw 'Refusing to adopt an unrelated nonempty LaobanTools directory.'
    }
    if ((Test-Path -LiteralPath $prefix) -and ((Get-Item -LiteralPath $prefix).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Installation directory cannot be a reparse point.' }
    $state = Read-InstallerState $prefix
    $Version = Get-InstallerVersion $Version $prefix $toolchain -Refresh
    if ($state) {
        $Pnpm = $state.pnpmVersion
        if ($state.laobanVersion -ne $Version) {
            Write-Host "Updating Laoban $($state.laobanVersion) to $Version"
        }
    }
    Write-Host "Installing or repairing Laoban $Version and pnpm $Pnpm"
    New-Item -ItemType Directory -Path $prefix -Force | Out-Null
    if ((Get-Item -LiteralPath $prefix).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Installation directory cannot be a reparse point.' }
    Invoke-Checked icacls.exe @($prefix,'/inheritance:r','/grant:r','*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F','*S-1-5-32-545:(OI)(CI)RX')
    Install-OrdinaryPackages $Version $Pnpm $prefix $toolchain
    $bin = Join-Path $prefix 'node_modules\.bin'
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
