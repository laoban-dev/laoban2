# Optional Windows infrastructure configuration. DPAPI machine protection
# plus the installation's role-specific ACLs protect credentials at rest.
function Set-LaobanServiceAccess([string]$Root,[string]$HostName,[string]$Role) {
    if ($Role -notin @('worker','manager')) { throw 'Invalid Windows service role.' }
    $path = if ($Role -eq 'manager') { Join-Path $Root 'manager-private\network.dpapi' } else { Join-Path $Root 'worker-network.dpapi' }
    Write-Host "Windows SMB credential for $Role on $HostName (cancel to retain existing settings)"
    $credential = Get-Credential -Message "Windows account granted the Laoban $Role role on $HostName"
    if (-not $credential) { throw 'Windows authentication configuration cancelled.' }
    Add-Type -AssemblyName System.Security
    $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json @{user=$credential.UserName;password=$credential.GetNetworkCredential().Password} -Compress))
    $temporary = "$path.$([Guid]::NewGuid()).tmp"
    try {
        $encrypted = [Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::LocalMachine)
        [IO.File]::WriteAllBytes($temporary,$encrypted)
        if (Test-Path -LiteralPath $path) { [IO.File]::Replace($temporary,$path,[NullString]::Value) }
        else { Move-Item -LiteralPath $temporary -Destination $path }
    } finally {
        [Array]::Clear($bytes,0,$bytes.Length)
        Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    }
}
