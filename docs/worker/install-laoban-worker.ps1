# Run in an elevated PowerShell terminal, after configuring the two SMB shares.
[CmdletBinding(DefaultParameterSetName="Direct")]
param(
    [Parameter(Mandatory,ParameterSetName="Direct")][Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^[a-z0-9][a-z0-9-]{0,39}$')][string]$Name,
    [Parameter(Mandatory,ParameterSetName="Direct")][Parameter(Mandatory,ParameterSetName="Manual")][string]$CommunicationDirectory,
    [Parameter(Mandatory,ParameterSetName="Manual")][string]$ManagementDirectory,
    [Parameter(Mandatory,ParameterSetName="Manual")][string]$ManagementPublicKey,
    [Parameter(Mandatory,ParameterSetName="Manual")][string]$EvidencePrivateKey,
    [Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')][string]$LaobanVersion,
    [Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')][string]$ManagerVersion,
    [Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$WinSwSha256,
    [string]$WinSwPath,
    [Parameter(ParameterSetName="Direct")][switch]$InteractiveAccess,
    [Parameter(ParameterSetName="Direct")][string]$AccessName,
    [switch]$RequirePrerequisites,
    [Parameter(ParameterSetName="Direct")][switch]$ManagedPool,
    [string]$InstallerDirectory = $PSScriptRoot,
    [ValidatePattern('^\d+\.\d+\.\d+$')][string]$PnpmVersion = '12.30.1',
    [string]$Root = "$env:ProgramData\LaobanWorker",
    [ValidateSet('LocalService','NetworkService')][string]$WorkerAccount = 'NetworkService'
)
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $InstallerDirectory 'install-laoban.ps1'))))
Assert-LaobanAdministrator
# A manager may be replaced only before the worker has been verified and
# while neither service nor a manager process is active. Never remove an
# existing service, its account configuration, cache or logs to retry setup.
function Test-IncompleteWorkerInstallation([string]$Root,[string]$Name) {
    if (Test-Path -LiteralPath (Join-Path $Root 'worker-run\ready.json')) { return $false }
    $statePath = Join-Path $Root 'state.json'
    if (Test-Path -LiteralPath $statePath) {
        $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
        if ($state.pending -or $state.desiredRunning -ne $true) { return $false }
    }
    foreach ($role in @('worker','manager')) {
        $id = "laoban-$role-$Name"
        $service = Get-CimInstance -ClassName Win32_Service -Filter "Name='$id'" -ErrorAction Stop
        if ($service) {
            $expected = Join-Path $Root "services\service-$id\service.exe"
            if ($service.PathName -ne $expected -and $service.PathName -ne ('"' + $expected + '"')) {
                throw "Windows service $id belongs to another executable: $($service.PathName)"
            }
            if ($service.State -ne 'Stopped') { return $false }
        }
    }
    Assert-InstallerNotRunning $Root
    return $true
}
function Get-ManagedManagerSelection([string]$Root,[string]$Name,[string]$WorkerAccount,[string]$CommunicationDirectory,[string]$LaobanVersion) {
    $existing = $null
    $existingConfig = Join-Path $Root 'manager.json'
    if (Test-Path -LiteralPath $existingConfig) {
        $existing = Get-Content -LiteralPath $existingConfig -Raw | ConvertFrom-Json
        if ($existing.poolAccess -ne 'windows' -or $existing.accessMode -ne 'filesystem' -or $existing.communication -ne $CommunicationDirectory -or $existing.name -ne $Name -or $existing.workerAccount -ne $WorkerAccount -or $existing.managerVersion -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
            throw 'Existing service configuration differs. Drain and uninstall the previous services, archive the old LaobanWorker directory, then retry.'
        }
    }
    $bootstrapPath = Join-Path $Root 'bootstrap.json'
    if (-not (Test-Path -LiteralPath $bootstrapPath)) { return @{version=$LaobanVersion;recover=$false} }
    $bootstrap = Get-Content -LiteralPath $bootstrapPath -Raw | ConvertFrom-Json
    if ($bootstrap.mode -ne 'windows-filesystem' -or $bootstrap.managerVersion -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
        throw 'Archive the previous incomplete legacy installation before retrying.'
    }
    if ($bootstrap.name -ne $Name -or $bootstrap.workerAccount -ne $WorkerAccount) { throw 'Existing worker identity differs.' }
    $version = if ($existing) { $existing.managerVersion } else { $bootstrap.managerVersion }
    # Interrupted retries can have advanced one of the two records.
    $recover = Test-IncompleteWorkerInstallation $Root $Name
    if ($recover) {
        $version = Select-NewerRelease $version $bootstrap.managerVersion
        $version = Select-NewerRelease $version $LaobanVersion
        Write-Host "Recovering incomplete installation with manager $version"
    } elseif ($version -ne $LaobanVersion) {
        Write-Host "Retaining independent manager $version (existing worker readiness or active services)"
    }
    return @{version=$version;recover=$recover}
}
$WinSwVersion = '2.12.0'
$direct = $PSCmdlet.ParameterSetName -eq 'Direct'
if ($direct) {
    $WinSwVersion = '2.15.0'
    $WinSwSha256 = '224bc2a25e9a7897cd465fa77e1e042d8fe317e48ab45c6f8ae1f15452f8f99a'
}
$Root = [IO.Path]::GetFullPath($Root)
if ($Root -notmatch '^[A-Za-z]:\\.+' -or $Root -eq $env:windir -or $Root -eq $env:ProgramData) { throw 'Choose a dedicated local installation directory.' }
if ($direct) {
    $ManagementDirectory = Join-Path $Root 'manager-private\management'
    if ($ManagedPool) {
        if ($CommunicationDirectory -notmatch '^\\\\([^\\]+)\\worker-communication$') { throw 'Use the development PC name or its worker-communication share.' }
        $server = $Matches[1]
        $ManagementDirectory = "\\$server\worker-management"
    }
}
if ($CommunicationDirectory -notmatch '^\\\\' -or (-not $direct -and $ManagementDirectory -notmatch '^\\\\') ) { throw 'Use separate UNC shares, not mapped drives.' }
if ($CommunicationDirectory.TrimEnd('\') -eq $ManagementDirectory.TrimEnd('\')) { throw 'Management and execution shares must be separate.' }
if ((Test-Path -LiteralPath $Root) -and ((Get-Item -LiteralPath $Root).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Installation directory cannot be a reparse point.' }
if ((Test-Path -LiteralPath $Root) -and (Get-ChildItem -LiteralPath $Root -Force | Select-Object -First 1) -and -not (Test-Path -LiteralPath (Join-Path $Root 'bootstrap.json'))) {
    throw 'Refusing to take ownership of a nonempty directory that is not a Laoban installation.'
}
if ($ManagedPool) {
    $tasks = @(Get-ScheduledTask -TaskPath '\' | Where-Object {
        $_.TaskName -match '^Laoban Worker S-1-[0-9-]+$' -and $_.Description -eq 'Laoban environment worker (current Windows user)'
    })
    foreach ($task in $tasks) {
        if ($task.State -eq 'Running') {
            throw 'A previous sign-in worker is still running. Drain it using laoban admin worker stop on the development PC, then retry this installer.'
        }
        Disable-ScheduledTask -InputObject $task | Out-Null
    }
}
$toolchain = if ($RequirePrerequisites) { Get-LaobanPrerequisites } else { Install-LaobanPrerequisites }
$node = $toolchain.node
$git = $toolchain.git
$npmCli = $toolchain.npmCli
$recoverManager = $false
if ($direct) {
    $LaobanVersion = Get-InstallerVersion '' (Join-Path $env:ProgramFiles 'LaobanTools') $toolchain
    $ManagerVersion = $LaobanVersion
    if ($ManagedPool) {
        $selection = Get-ManagedManagerSelection $Root $Name $WorkerAccount $CommunicationDirectory $LaobanVersion
        $ManagerVersion = $selection.version
        $recoverManager = $selection.recover
    }
    Write-Host "Installing $Name with Laoban $LaobanVersion; manager $ManagerVersion; communication: $CommunicationDirectory"
}
New-Item -ItemType Directory -Path $Root -Force | Out-Null
if ((Get-Item -LiteralPath $Root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Installation directory cannot be a reparse point.' }
$workerSid = if ($WorkerAccount -eq 'NetworkService') { '*S-1-5-20' } else { '*S-1-5-19' }
# Protect code, launcher and state; only worker data/logs receive Modify.
Invoke-Checked icacls.exe @($Root,'/inheritance:r','/grant:r','*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F',"${workerSid}:(OI)(CI)RX")
$bootstrapRecord = [ordered]@{name=$Name;workerAccount=$WorkerAccount}
if ($ManagedPool) { $bootstrapRecord['mode']='windows-filesystem'; $bootstrapRecord['managerVersion']=$ManagerVersion }
$bootstrapPath = Join-Path $Root 'bootstrap.json'
# Claim a fresh directory before any downloads. For a retry, advance the
# retained version only after npm has verified the exact manager package.
if (-not (Test-Path -LiteralPath $bootstrapPath)) { Write-JsonOnce $bootstrapPath $bootstrapRecord }
$winsw = Join-Path $Root 'WinSW.exe'
if (-not (Test-Path -LiteralPath $winsw)) {
    $temp = Join-Path $Root ('winsw-' + [Guid]::NewGuid() + '.tmp')
    try {
        if ($WinSwPath) { Copy-Item -LiteralPath $WinSwPath -Destination $temp }
        else { Invoke-WebRequest -Uri "https://github.com/winsw/winsw/releases/download/v$WinSwVersion/WinSW-x64.exe" -OutFile $temp }
        if ((Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash -ne $WinSwSha256) { throw 'WinSW SHA256 mismatch.' }
        Move-Item -LiteralPath $temp -Destination $winsw
    } finally { Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue }
}
if ((Get-FileHash -LiteralPath $winsw -Algorithm SHA256).Hash -ne $WinSwSha256) { throw 'Retained WinSW binary does not match the trusted hash.' }
$tools = Join-Path $Root 'tools'
$null = Install-Pinned 'pnpm' $PnpmVersion $tools $toolchain
$managerPrefix = Join-Path $Root 'manager'
if ($recoverManager -and -not (Test-IncompleteWorkerInstallation $Root $Name)) {
    throw 'Worker services became active during setup. No manager package was replaced; retry the installer.'
}
$package = Install-Pinned '@laoban/worker-manager' $ManagerVersion $managerPrefix $toolchain -AllowUpgrade:$recoverManager
$managerRoot = Join-Path $managerPrefix 'node_modules\@laoban\worker-manager'
$managerEntry = [IO.Path]::GetFullPath((Join-Path $managerRoot $package.bin.'laoban-worker-manager'))
if (-not $managerEntry.StartsWith($managerRoot + '\',[StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $managerEntry)) { throw 'Invalid manager entry point.' }
Write-JsonOnce $bootstrapPath $bootstrapRecord -AllowManagerVersionChange:$recoverManager
$cache = Join-Path $Root 'cache'
$run = Join-Path $Root 'worker-run'
foreach ($path in @($cache,$run)) {
    New-Item -ItemType Directory -Path $path -Force | Out-Null
    Invoke-Checked icacls.exe @($path,'/grant:r',"${workerSid}:(OI)(CI)M")
}
$runtime = Join-Path $Root 'worker.json'
Write-JsonOnce $runtime ([ordered]@{workers=[ordered]@{directory=$CommunicationDirectory;workingDirectory=$cache}})
$publicKey = Join-Path $Root 'management-public.pem'
$privateDir = Join-Path $Root 'manager-private'
New-Item -ItemType Directory -Path $privateDir -Force | Out-Null
Invoke-Checked icacls.exe @($privateDir,'/inheritance:r','/grant:r','*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F')
$evidenceKey = Join-Path $privateDir 'evidence-private.pem'
if ($ManagedPool) {
    $localManagement = Join-Path $privateDir 'management'
    New-Item -ItemType Directory -Path $localManagement -Force | Out-Null
    foreach ($pair in @(@((Join-Path $privateDir 'local-control-private.pem'),(Join-Path $privateDir 'local-control-public.pem')), @((Join-Path $privateDir 'local-evidence-private.pem'),(Join-Path $privateDir 'local-evidence-public.pem')))) {
        if (-not (Test-Path -LiteralPath $pair[0])) { Invoke-Checked $node @($managerEntry,'keygen','--private-key',$pair[0],'--public-key',$pair[1]) }
        if (-not (Test-Path -LiteralPath $pair[1])) { throw 'Incomplete local manager signing keys.' }
    }
}
if ($direct -and -not $ManagedPool) {
    New-Item -ItemType Directory -Path $ManagementDirectory -Force | Out-Null
    $controlKey = Join-Path $privateDir 'control-private.pem'
    $evidencePublic = Join-Path $privateDir 'evidence-public.pem'
    # Local-only signed manager control; never grant privileged control to the execution share.
    foreach ($pair in @(@($controlKey,$publicKey),@($evidenceKey,$evidencePublic))) {
        if (-not (Test-Path -LiteralPath $pair[0])) {
            Invoke-Checked $node @($managerEntry,'keygen','--private-key',$pair[0],'--public-key',$pair[1])
        }
        if (-not (Test-Path -LiteralPath $pair[1])) { throw 'Incomplete local manager signing keys.' }
    }
} elseif (-not $ManagedPool) {
    if (-not (Test-Path -LiteralPath $publicKey)) { Copy-Item -LiteralPath $ManagementPublicKey -Destination $publicKey }
    if ((Get-FileHash -LiteralPath $publicKey).Hash -ne (Get-FileHash -LiteralPath $ManagementPublicKey).Hash) { throw 'Management public key differs.' }
    if (-not (Test-Path -LiteralPath $evidenceKey)) { Copy-Item -LiteralPath $EvidencePrivateKey -Destination $evidenceKey }
    if ((Get-FileHash -LiteralPath $evidenceKey).Hash -ne (Get-FileHash -LiteralPath $EvidencePrivateKey).Hash) { throw 'Evidence private key differs.' }
}
$config = Join-Path $Root 'manager.json'
$configuration = [ordered]@{name=$Name;communication=$CommunicationDirectory;management=$ManagementDirectory;node=$node;npmCli=$npmCli;git=$git;winsw=$winsw;managerEntry=$managerEntry;managerVersion=$ManagerVersion;managementPublicKey=$publicKey;evidencePrivateKey=$evidenceKey;workerConfig=$runtime;workerAccount=$WorkerAccount}
if ($ManagedPool) { $configuration['poolAccess'] = 'windows'; $configuration['accessMode'] = 'filesystem' }
Write-JsonOnce $config $configuration -AllowManagerVersionChange:$recoverManager
Invoke-Checked $node @($managerEntry,'install-machine','--config',$config,'--version',$LaobanVersion)
$logs = Join-Path $Root "services\service-laoban-worker-$Name\logs"
Invoke-Checked icacls.exe @($logs,'/grant:r',"${workerSid}:(OI)(CI)M")
if ($ManagedPool -and ($InteractiveAccess -or $AccessName)) {
    . ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $InstallerDirectory 'access.ps1'))))
    Set-WorkerAccess $Root $Name $AccessName -InteractiveAccess:$InteractiveAccess
}
function Start-AndVerifyMachine {
    Invoke-Checked $node @($managerEntry,'start-machine','--config',$config)
    if ($direct) {
        Write-Host "Waiting for worker registration on $CommunicationDirectory"
        Invoke-Checked $node @($managerEntry,'verify-machine','--config',$config)
    }
}
if ($direct) {
    # Clear only previous failed access observations. The service processes
    # themselves probe the shares again; never prompt for or map credentials.
    foreach ($file in @('manager-access.json','worker-run\worker-access.json')) {
        $path = Join-Path $Root $file
        if ((Test-Path -LiteralPath $path) -and -not (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json).ok) { Remove-Item -LiteralPath $path -Force }
    }
}
Start-AndVerifyMachine
if ($ManagedPool) {
    Invoke-Checked $node @($managerEntry,'ensure-machine','--config',$config,'--version',$LaobanVersion)
    foreach ($task in $tasks) { Unregister-ScheduledTask -InputObject $task -Confirm:$false }
}
Write-Host "Installed $Name. Both Windows services verified; inspect them with laoban admin worker service-status."
