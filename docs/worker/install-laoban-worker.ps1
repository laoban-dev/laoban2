# Run in an elevated PowerShell terminal, after configuring the two SMB shares.
[CmdletBinding(DefaultParameterSetName="Manual")]
param(
    [Parameter(Mandatory,ParameterSetName="Enrolment")][string]$Enrollment,
    [Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^[a-z0-9][a-z0-9-]{0,39}$')][string]$Name,
    [Parameter(Mandatory,ParameterSetName="Manual")][string]$CommunicationDirectory,
    [Parameter(Mandatory,ParameterSetName="Manual")][string]$ManagementDirectory,
    [Parameter(Mandatory,ParameterSetName="Manual")][string]$ManagementPublicKey,
    [Parameter(Mandatory,ParameterSetName="Manual")][string]$EvidencePrivateKey,
    [Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')][string]$LaobanVersion,
    [Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')][string]$ManagerVersion,
    [Parameter(Mandatory,ParameterSetName="Manual")][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$WinSwSha256,
    [string]$WinSwPath,
    [ValidatePattern('^\d+\.\d+\.\d+$')][string]$PnpmVersion = '12.30.1',
    [string]$Root = "$env:ProgramData\LaobanWorker",
    [ValidateSet('LocalService','NetworkService')][string]$WorkerAccount = 'NetworkService'
)
$ErrorActionPreference = 'Stop'
function Invoke-Checked([string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable returned $LASTEXITCODE" }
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
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run in an elevated terminal.' }
# Enrolment is an administrator-controlled local directory, never an SMB share.
# Do not echo its contents; it contains two limited SMB passwords and signing material.
$enrolled = $null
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
    $ManagementPublicKey = Join-Path (Split-Path $enrolPath) 'control-public.pem'
    $EvidencePrivateKey = Join-Path (Split-Path $enrolPath) 'evidence-private.pem'
}
$Root = [IO.Path]::GetFullPath($Root)
if ($Root -notmatch '^[A-Za-z]:\\.+' -or $Root -eq $env:windir -or $Root -eq $env:ProgramData) { throw 'Choose a dedicated local installation directory.' }
if ($CommunicationDirectory -notmatch '^\\\\' -or $ManagementDirectory -notmatch '^\\\\') { throw 'Use separate UNC shares, not mapped drives.' }
if ($CommunicationDirectory.TrimEnd('\') -eq $ManagementDirectory.TrimEnd('\')) { throw 'Management and execution shares must be separate.' }
if ((Test-Path -LiteralPath $Root) -and (Get-ChildItem -LiteralPath $Root -Force | Select-Object -First 1) -and -not (Test-Path -LiteralPath (Join-Path $Root 'bootstrap.json'))) {
    throw 'Refusing to take ownership of a nonempty directory that is not a Laoban installation.'
}
New-Item -ItemType Directory -Path $Root -Force | Out-Null
if ((Get-Item -LiteralPath $Root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Installation directory cannot be a reparse point.' }
$workerSid = if ($WorkerAccount -eq 'NetworkService') { '*S-1-5-20' } else { '*S-1-5-19' }
# Protect code, launcher and state; only worker data/logs receive Modify.
Invoke-Checked icacls.exe @($Root,'/inheritance:r','/grant:r','*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F',"${workerSid}:(OI)(CI)RX")
Write-JsonOnce (Join-Path $Root 'bootstrap.json') ([ordered]@{name=$Name;workerAccount=$WorkerAccount})
foreach ($tool in @(@{command='node.exe';id='OpenJS.NodeJS.LTS'},@{command='git.exe';id='Git.Git'})) {
    if (-not (Get-Command $tool.command -ErrorAction SilentlyContinue)) {
        Invoke-Checked winget.exe @('install','--id',$tool.id,'--exact','--scope','machine','--silent','--accept-package-agreements','--accept-source-agreements')
        $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
    }
}
$node = (Get-Command node.exe).Source
$git = (Get-Command git.exe).Source
$npmCli = Join-Path (Split-Path $node) 'node_modules\npm\bin\npm-cli.js'
if (-not (Test-Path -LiteralPath $npmCli)) { throw 'Node installation must include npm.' }
$nodeVersion = & $node -p 'process.versions.node'
if ($LASTEXITCODE -ne 0 -or [version]$nodeVersion -lt [version]'24.7.0') { throw 'Laoban requires Node 24.7 or later.' }
$winsw = Join-Path $Root 'WinSW.exe'
if (-not (Test-Path -LiteralPath $winsw)) {
    $temp = Join-Path $Root ('winsw-' + [Guid]::NewGuid() + '.tmp')
    try {
        if ($WinSwPath) { Copy-Item -LiteralPath $WinSwPath -Destination $temp }
        else { Invoke-WebRequest -Uri 'https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW-x64.exe' -OutFile $temp }
        if ((Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash -ne $WinSwSha256) { throw 'WinSW SHA256 mismatch.' }
        Move-Item -LiteralPath $temp -Destination $winsw
    } finally { Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue }
}
if ((Get-FileHash -LiteralPath $winsw -Algorithm SHA256).Hash -ne $WinSwSha256) { throw 'Retained WinSW binary does not match the trusted hash.' }
function Install-Pinned([string]$Package,[string]$Version,[string]$Prefix) {
    $manifest = Join-Path $Prefix ("node_modules\" + $Package.Replace('/','\') + '\package.json')
    if (-not (Test-Path -LiteralPath $manifest)) {
        New-Item -ItemType Directory -Path $Prefix -Force | Out-Null
        Invoke-Checked $node @($npmCli,'install','--prefix',$Prefix,'--registry=https://registry.npmjs.org/','--ignore-scripts','--no-audit','--no-fund','--save-exact',"$Package@$Version") | Out-Host
    }
    $data = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
    if ($data.name -ne $Package -or $data.version -ne $Version) { throw "Installed package differs: $Package" }
    return $data
}
$tools = Join-Path $Root 'tools'
$null = Install-Pinned 'pnpm' $PnpmVersion $tools
$managerPrefix = Join-Path $Root 'manager'
$package = Install-Pinned '@laoban/worker-manager' $ManagerVersion $managerPrefix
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
if (-not (Test-Path -LiteralPath $publicKey)) { Copy-Item -LiteralPath $ManagementPublicKey -Destination $publicKey }
if ((Get-FileHash -LiteralPath $publicKey).Hash -ne (Get-FileHash -LiteralPath $ManagementPublicKey).Hash) { throw 'Management public key differs.' }
$privateDir = Join-Path $Root 'manager-private'
New-Item -ItemType Directory -Path $privateDir -Force | Out-Null
Invoke-Checked icacls.exe @($privateDir,'/inheritance:r','/grant:r','*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F')
$evidenceKey = Join-Path $privateDir 'evidence-private.pem'
if (-not (Test-Path -LiteralPath $evidenceKey)) { Copy-Item -LiteralPath $EvidencePrivateKey -Destination $evidenceKey }
if ((Get-FileHash -LiteralPath $evidenceKey).Hash -ne (Get-FileHash -LiteralPath $EvidencePrivateKey).Hash) { throw 'Evidence private key differs.' }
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

if ($enrolled) {
    Invoke-Checked $node @($managerEntry,'verify-machine','--config',$config)
}
Write-Host "Installed $Name. Verify manager and worker registrations from the development PC; share access is identity-specific."
