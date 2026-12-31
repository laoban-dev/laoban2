# Run in an elevated PowerShell terminal, after configuring the two SMB shares.
[CmdletBinding(DefaultParameterSetName="Direct")]
param(
    [Parameter(Mandatory,ParameterSetName="Enrolment")][string]$Enrollment,
    [Parameter(Mandatory,ParameterSetName="Direct")][Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^[a-z0-9][a-z0-9-]{0,39}$')][string]$Name,
    [Parameter(Mandatory,ParameterSetName="Direct")][Parameter(Mandatory,ParameterSetName="Manual")][string]$CommunicationDirectory,
    [Parameter(Mandatory,ParameterSetName="Manual")][string]$ManagementDirectory,
    [Parameter(Mandatory,ParameterSetName="Manual")][string]$ManagementPublicKey,
    [Parameter(Mandatory,ParameterSetName="Manual")][string]$EvidencePrivateKey,
    [Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')][string]$LaobanVersion,
    [Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')][string]$ManagerVersion,
    [Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$WinSwSha256,
    [Parameter(ParameterSetName="Direct")][string]$SmbUser,
    [string]$WinSwPath,
    [switch]$RequirePrerequisites,
    [ValidatePattern('^\d+\.\d+\.\d+$')][string]$PnpmVersion = '12.30.1',
    [string]$Root = "$env:ProgramData\LaobanWorker",
    [ValidateSet('LocalService','NetworkService')][string]$WorkerAccount = 'NetworkService'
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'install-laoban.ps1')
Assert-LaobanAdministrator
# Enrolment is an administrator-controlled local directory, never an SMB share.
# Do not echo its contents; it contains two limited SMB passwords and signing material.
$enrolled = $null
$WinSwVersion = '2.12.0'
$direct = $PSCmdlet.ParameterSetName -eq 'Direct'
if ($direct) {
    $WinSwVersion = '2.15.0'
    $WinSwSha256 = '224bc2a25e9a7897cd465fa77e1e042d8fe317e48ab45c6f8ae1f15452f8f99a'
}
if ($Enrollment) {
    $enrolPath = (Resolve-Path -LiteralPath $Enrollment).Path
    if ($enrolPath -notmatch '^[A-Za-z]:\\') { throw 'Copy enrolment to trusted local media before installing.' }
    $enrolled = Get-Content -LiteralPath $enrolPath -Raw | ConvertFrom-Json
    if ($enrolled.version -ne 1 -or $enrolled.name -cnotmatch '^[a-z0-9][a-z0-9-]{0,39}$' -or
        $enrolled.laobanVersion -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$' -or
        $enrolled.managerVersion -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$' -or
        $enrolled.winSwSha256 -notmatch '^[a-fA-F0-9]{64}$' -or
        $enrolled.workerCredential.name -cnotmatch '^lbw[0-9a-f]{14}$' -or
        $enrolled.managerCredential.name -cnotmatch '^lbm[0-9a-f]{14}$' -or
        $enrolled.workerCredential.password -cnotmatch '^Aa1![A-Za-z0-9_-]{43}$' -or
        $enrolled.managerCredential.password -cnotmatch '^Aa1![A-Za-z0-9_-]{43}$') {
        throw 'Invalid enrolment.'
    }
    if ($enrolled.communication -notmatch '^\\\\([a-zA-Z0-9-]+)\\worker-communication$') { throw 'Invalid execution share.' }
    $server = $Matches[1]
    if ($enrolled.management -ne ('\\'+$server+'\worker-management')) { throw 'Invalid management share.' }
    if ($WorkerAccount -ne 'NetworkService') { throw 'Enrolled workers require NetworkService.' }
    $Name = $enrolled.name
    $CommunicationDirectory = $enrolled.communication
    $ManagementDirectory = $enrolled.management
    $LaobanVersion = $enrolled.laobanVersion
    $ManagerVersion = $enrolled.managerVersion
    $WinSwSha256 = $enrolled.winSwSha256
    if ($null -ne $enrolled.winSwVersion) {
        if ($enrolled.winSwVersion -cne '2.15.0' -or $WinSwSha256 -ne '224bc2a25e9a7897cd465fa77e1e042d8fe317e48ab45c6f8ae1f15452f8f99a') { throw 'Unsupported WinSW release in enrolment.' }
        $WinSwVersion = $enrolled.winSwVersion
    }
    $ManagementPublicKey = Join-Path (Split-Path $enrolPath) 'control-public.pem'
    $EvidencePrivateKey = Join-Path (Split-Path $enrolPath) 'evidence-private.pem'
}
$Root = [IO.Path]::GetFullPath($Root)
if ($Root -notmatch '^[A-Za-z]:\\.+' -or $Root -eq $env:windir -or $Root -eq $env:ProgramData) { throw 'Choose a dedicated local installation directory.' }
if ($direct) { $ManagementDirectory = Join-Path $Root 'manager-private\management' }
if ($CommunicationDirectory -notmatch '^\\\\' -or (-not $direct -and $ManagementDirectory -notmatch '^\\\\') ) { throw 'Use separate UNC shares, not mapped drives.' }
if ($CommunicationDirectory.TrimEnd('\') -eq $ManagementDirectory.TrimEnd('\')) { throw 'Management and execution shares must be separate.' }
if ((Test-Path -LiteralPath $Root) -and (Get-ChildItem -LiteralPath $Root -Force | Select-Object -First 1) -and -not (Test-Path -LiteralPath (Join-Path $Root 'bootstrap.json'))) {
    throw 'Refusing to take ownership of a nonempty directory that is not a Laoban installation.'
}
$toolchain = if ($RequirePrerequisites) { Get-LaobanPrerequisites } else { Install-LaobanPrerequisites }
$node = $toolchain.node
$git = $toolchain.git
$npmCli = $toolchain.npmCli
if ($direct) {
    $LaobanVersion = Get-InstallerVersion '' (Join-Path $env:ProgramFiles 'LaobanTools') $toolchain
    $ManagerVersion = $LaobanVersion
    Write-Host "Installing $Name with Laoban $LaobanVersion; communication: $CommunicationDirectory"
}
New-Item -ItemType Directory -Path $Root -Force | Out-Null
if ((Get-Item -LiteralPath $Root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Installation directory cannot be a reparse point.' }
$workerSid = if ($WorkerAccount -eq 'NetworkService') { '*S-1-5-20' } else { '*S-1-5-19' }
# Protect code, launcher and state; only worker data/logs receive Modify.
Invoke-Checked icacls.exe @($Root,'/inheritance:r','/grant:r','*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F',"${workerSid}:(OI)(CI)RX")
Write-JsonOnce (Join-Path $Root 'bootstrap.json') ([ordered]@{name=$Name;workerAccount=$WorkerAccount})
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
$package = Install-Pinned '@laoban/worker-manager' $ManagerVersion $managerPrefix $toolchain
$managerRoot = Join-Path $managerPrefix 'node_modules\@laoban\worker-manager'
$managerEntry = [IO.Path]::GetFullPath((Join-Path $managerRoot $package.bin.'laoban-worker-manager'))
if (-not $managerEntry.StartsWith($managerRoot + '\',[StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $managerEntry)) { throw 'Invalid manager entry point.' }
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
if ($direct) {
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
    if ($SmbUser) {
        $networkFile = Join-Path $Root 'worker-network.json'
        if (Test-Path -LiteralPath $networkFile) {
            $credential = Get-Content -LiteralPath $networkFile -Raw | ConvertFrom-Json
            if ($credential.user -ne $SmbUser) { throw 'Existing SMB user differs; inspect local service configuration.' }
        } else {
            $secure = Read-Host "SMB password for $SmbUser" -AsSecureString
            $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
            try { $credential = [ordered]@{user=$SmbUser;password=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)} }
            finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
            if (-not $credential.password) { throw 'SMB password cannot be empty.' }
            Write-JsonOnce $networkFile $credential
        }
        Write-JsonOnce (Join-Path $privateDir 'network.json') ([ordered]@{user=$credential.user;password=$credential.password})
    }
} else {
    if (-not (Test-Path -LiteralPath $publicKey)) { Copy-Item -LiteralPath $ManagementPublicKey -Destination $publicKey }
    if ((Get-FileHash -LiteralPath $publicKey).Hash -ne (Get-FileHash -LiteralPath $ManagementPublicKey).Hash) { throw 'Management public key differs.' }
    if (-not (Test-Path -LiteralPath $evidenceKey)) { Copy-Item -LiteralPath $EvidencePrivateKey -Destination $evidenceKey }
    if ((Get-FileHash -LiteralPath $evidenceKey).Hash -ne (Get-FileHash -LiteralPath $EvidencePrivateKey).Hash) { throw 'Evidence private key differs.' }
}
if ($enrolled) {
    Write-JsonOnce (Join-Path $Root 'worker-network.json') ([ordered]@{user=($server+'\'+$enrolled.workerCredential.name);password=$enrolled.workerCredential.password})
    Write-JsonOnce (Join-Path $privateDir 'network.json') ([ordered]@{user=($server+'\'+$enrolled.managerCredential.name);password=$enrolled.managerCredential.password})
}
$config = Join-Path $Root 'manager.json'
Write-JsonOnce $config ([ordered]@{name=$Name;communication=$CommunicationDirectory;management=$ManagementDirectory;node=$node;npmCli=$npmCli;git=$git;winsw=$winsw;managerEntry=$managerEntry;managerVersion=$ManagerVersion;managementPublicKey=$publicKey;evidencePrivateKey=$evidenceKey;workerConfig=$runtime;workerAccount=$WorkerAccount})
Invoke-Checked $node @($managerEntry,'install-machine','--config',$config,'--version',$LaobanVersion)
$logs = Join-Path $Root "services\service-laoban-worker-$Name\logs"
Invoke-Checked icacls.exe @($logs,'/grant:r',"${workerSid}:(OI)(CI)M")
Invoke-Checked $node @($managerEntry,'start-machine','--config',$config)

if ($enrolled -or $direct) {
    Write-Host "Waiting for worker registration on $CommunicationDirectory"
    Invoke-Checked $node @($managerEntry,'verify-machine','--config',$config)
}
Write-Host "Installed $Name. Verify manager and worker registrations from the development PC; share access is identity-specific."
