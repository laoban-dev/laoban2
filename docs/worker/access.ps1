# Optional workgroup access administration. All password prompts stay inside
# Windows PowerShell; never put passwords in argv, XML, JSON or the pool.
function Get-AccessAccounts([string]$Name) {
    if ($Name -notmatch '^[a-z0-9][a-z0-9-]{0,15}$') { throw 'Use an access name of up to 16 letters, digits or hyphens (e.g. worker01).' }
    @{ worker="lbw-$Name"; manager="lbm-$Name" }
}
function Get-AccessGroup([string]$Role) {
    if ($Role -eq 'worker') { 'Build Workers' } else { 'Build Managers' }
}
function Ensure-AccessGroup([string]$Name) {
    if (-not (Get-LocalGroup -Name $Name -ErrorAction SilentlyContinue)) {
        New-LocalGroup -Name $Name -Description 'Laoban pool access role' | Out-Null
    }
}
function Grant-AccessFolder([string]$Path,[string[]]$Rules) {
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) { throw "Missing directory: $Path" }
    if ((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Refusing reparse point: $Path" }
    Write-Host "Configure filesystem permissions: $Path"
    & icacls.exe $Path /grant:r @Rules
    if ($LASTEXITCODE -ne 0) { throw "Filesystem permissions failed: $Path (icacls exit $LASTEXITCODE)" }
}
function Ensure-ShareRole([string]$Share,[string]$Principal) {
    $entry = @(Get-SmbShareAccess -Name $Share | Where-Object { $_.AccountName -eq $Principal })
    if ($entry.Count -eq 1 -and $entry[0].AccessControlType -eq 'Allow' -and $entry[0].AccessRight -eq 'Change') { return }
    if ($entry | Where-Object { $_.AccessControlType -eq 'Deny' }) { throw "Explicit deny on $Share for $Principal; inspect Windows policy before retrying." }
    if ($entry.Count) { Revoke-SmbShareAccess -Name $Share -AccountName $Principal -Force | Out-Null }
    Grant-SmbShareAccess -Name $Share -AccountName $Principal -AccessRight Change -Force | Out-Null
}
function Set-HostAccess([string]$Root) {
    foreach ($role in @('worker','manager')) { Ensure-AccessGroup (Get-AccessGroup $role) }
    $w = "$env:COMPUTERNAME\$(Get-AccessGroup 'worker')"
    $m = "$env:COMPUTERNAME\$(Get-AccessGroup 'manager')"
    Write-Host 'Configure SMB permissions for Build Workers and Build Managers'
    Ensure-ShareRole worker-communication $w
    Ensure-ShareRole worker-communication $m
    Ensure-ShareRole worker-management $m
    Grant-AccessFolder (Join-Path $Root 'communication') @("${w}:(OI)(CI)M","${m}:(OI)(CI)M")
    Grant-AccessFolder (Join-Path $Root 'management') @("${m}:(OI)(CI)RX")
    Grant-AccessFolder (Join-Path $Root 'management\managers') @("${m}:(OI)(CI)M")
    Write-Host 'Host access ready. Authorise each PC: laoban admin worker access add worker01'
}
function Get-OwnedAccessUser([string]$Account,[string]$Description) {
    $user = Get-LocalUser -Name $Account -ErrorAction SilentlyContinue
    if ($user -and $user.Description -ne $Description) { throw "Account $Account already exists and is not owned by this access command. Choose another access name." }
    $user
}
function Ensure-AccessUser([string]$Account,[string]$Description,[switch]$Repair) {
    $user = Get-OwnedAccessUser $Account $Description
    if ($user -and -not $Repair) {
        if (-not $user.Enabled) { Enable-LocalUser -Name $Account }
        Write-Host "Reuse Windows account $Account (existing password retained)"
        return
    }
    $password = Read-Host "Password for $Account" -AsSecureString
    if ($password.Length -eq 0) { throw "A Windows password is required for $Account" }
    if ($user) { Set-LocalUser -Name $Account -Password $password; Enable-LocalUser -Name $Account }
    else { New-LocalUser -Name $Account -Description $Description -Password $password -PasswordNeverExpires | Out-Null }
    return $password
}
function Ensure-AccessMembership([string]$Group,[string]$Account) {
    $sid = (Get-LocalUser -Name $Account).SID
    if (-not (Get-LocalGroupMember -Group $Group | Where-Object { $_.SID -eq $sid })) {
        Add-LocalGroupMember -Group $Group -Member "$env:COMPUTERNAME\$Account"
    }
}
function Add-HostAccess([string]$Name) {
    $accounts = Get-AccessAccounts $Name
    foreach ($role in @('worker','manager')) {
        $account = $accounts[$role]
        $password = Ensure-AccessUser $account "Laoban host $role access $Name"
        if ($password) { $password.Dispose() }
        Ensure-AccessMembership (Get-AccessGroup $role) $account
    }
    Write-Host "Authorised $Name. On the worker PC run laoban admin worker setup, enter access name $Name and the same two Windows passwords."
}
function Remove-HostAccess([string]$Name) {
    $accounts = Get-AccessAccounts $Name
    foreach ($role in @('worker','manager')) {
        $account = $accounts[$role]
        $user = Get-OwnedAccessUser $account "Laoban host $role access $Name"
        if ($user) {
            Disable-LocalUser -Name $account
            $group = Get-AccessGroup $role
            if (Get-LocalGroupMember -Group $group | Where-Object { $_.SID -eq $user.SID }) {
                Remove-LocalGroupMember -Group $group -Member "$env:COMPUTERNAME\$account" -Confirm:$false
            }
        }
    }
    Write-Host "Access disabled for $Name. Existing SMB sessions may retain access until disconnected; stop the worker first. Accounts and evidence retained."
}
function Show-HostAccess([string]$Root) {
    foreach ($role in @('worker','manager')) {
        $group = Get-AccessGroup $role
        Write-Host "Group: $group"
        if (Get-LocalGroup -Name $group -ErrorAction SilentlyContinue) { Get-LocalGroupMember -Group $group | Format-Table -AutoSize | Out-Host }
        else { Write-Host 'Missing: run laoban admin worker access setup' }
    }
    Get-SmbShareAccess -Name worker-communication,worker-management | Format-Table -AutoSize | Out-Host
    foreach ($path in @('communication','management','management\managers','management\trust')) {
        $folder = Join-Path $Root $path
        if (Test-Path -LiteralPath $folder) { & icacls.exe $folder; if ($LASTEXITCODE -ne 0) { throw "Cannot inspect $folder" } }
        else { Write-Host "Missing: $folder" }
    }
}
# Add just SeServiceLogonRight without exporting/replacing machine policy.
function Grant-ServiceLogon([Security.Principal.SecurityIdentifier]$Sid) {
    if (-not ('LaobanServiceLogon' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class LaobanServiceLogon {
    [StructLayout(LayoutKind.Sequential)] struct Attributes {
        public int Length; public IntPtr Root, Name; public int Flags;
        public IntPtr Descriptor, Quality;
    }
    [StructLayout(LayoutKind.Sequential)] struct UnicodeString {
        public ushort Length, MaximumLength; public IntPtr Buffer;
    }
    [DllImport("advapi32.dll")] static extern uint LsaOpenPolicy(IntPtr system, ref Attributes attributes, uint access, out IntPtr policy);
    [DllImport("advapi32.dll")] static extern uint LsaAddAccountRights(IntPtr policy, IntPtr sid, UnicodeString[] rights, uint count);
    [DllImport("advapi32.dll")] static extern uint LsaClose(IntPtr policy);
    [DllImport("advapi32.dll")] static extern uint LsaNtStatusToWinError(uint status);
    static void Check(uint result) { if (result != 0) throw new Win32Exception((int)LsaNtStatusToWinError(result)); }
    public static void Grant(byte[] sid) {
        var a = new Attributes(); a.Length = Marshal.SizeOf(a);
        IntPtr policy; Check(LsaOpenPolicy(IntPtr.Zero, ref a, 0x810, out policy));
        IntPtr buffer = IntPtr.Zero, name = IntPtr.Zero;
        try {
            buffer = Marshal.AllocHGlobal(sid.Length); Marshal.Copy(sid, 0, buffer, sid.Length);
            string right = "SeServiceLogonRight"; name = Marshal.StringToHGlobalUni(right);
            var u = new UnicodeString { Length = (ushort)(right.Length * 2), MaximumLength = (ushort)((right.Length + 1) * 2), Buffer = name };
            Check(LsaAddAccountRights(policy, buffer, new [] { u }, 1));
        } finally { if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer); if (name != IntPtr.Zero) Marshal.FreeHGlobal(name); LsaClose(policy); }
    }
}
'@
    }
    $bytes = New-Object byte[] $Sid.BinaryLength
    $Sid.GetBinaryForm($bytes,0)
    [LaobanServiceLogon]::Grant($bytes)
}
function Set-AccessServiceIdentity($Service,[string]$Account,[Security.SecureString]$Password) {
    $sid = (Get-LocalUser -Name $Account).SID
    Grant-ServiceLogon $sid
    Write-Host "Configure $($Service.Name) to run as $Account"
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Password)
    try {
        $result = Invoke-CimMethod -InputObject $Service -MethodName Change -Arguments @{
            StartName=".\$Account"; StartPassword=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
        }
        if ($result.ReturnValue -ne 0) { throw "Windows service logon configuration failed for $($Service.Name) (code $($result.ReturnValue))" }
    } catch { throw "Cannot configure Windows service logon for $($Service.Name). Check the account, password and local service logon policy." }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $Password.Dispose() }
}
function Get-AccessServices([string]$Root,[string]$Name) {
    $services = @{}
    foreach ($role in @('worker','manager')) {
        $id = "laoban-$role-$Name"
        $service = Get-CimInstance -ClassName Win32_Service -Filter "Name='$id'"
        $expected = Join-Path $Root "services\service-$id\service.exe"
        if (-not $service -or ($service.PathName -ne $expected -and $service.PathName -ne ('"' + $expected + '"'))) { throw "Expected owned Windows service $id at $expected" }
        $services[$role] = $service
    }
    $services
}
function Get-ConfiguredAccessName($Services) {
    $worker = $Services.worker.StartName -replace '^.*\\',''
    $manager = $Services.manager.StartName -replace '^.*\\',''
    if ($worker -match '^lbw-([a-z0-9][a-z0-9-]{0,15})$') {
        $name = $Matches[1]
        if ($manager -eq "lbm-$name") { return $name }
    }
}
function Set-WorkerAccess([string]$Root,[string]$Name,[string]$AccessName,[switch]$InteractiveAccess) {
    $services = Get-AccessServices $Root $Name
    $configured = Get-ConfiguredAccessName $services
    $verified = $true
    foreach ($file in @('manager-access.json','worker-run\worker-access.json')) {
        $path = Join-Path $Root $file
        if (-not (Test-Path -LiteralPath $path) -or -not (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json).ok) { $verified = $false }
    }
    if (-not $AccessName -and $InteractiveAccess) {
        if ($verified) { return }
        $answer = Read-Host 'Access name authorised on the development PC (e.g. worker01, Enter to retain existing Windows identities)'
        if ($answer) { $AccessName = $answer }
    }
    if (-not $AccessName) { return }
    $accounts = Get-AccessAccounts $AccessName
    # Never reconfigure a live previously verified worker.
    if (Test-Path -LiteralPath (Join-Path $Root 'worker-run\ready.json')) {
        if ($configured -eq $AccessName -and $verified -and $services.worker.State -eq 'Running' -and $services.manager.State -eq 'Running') { return }
        if ($services.worker.State -ne 'Stopped') { throw 'Drain the previously verified worker with laoban admin worker stop-service before changing Windows identities.' }
    }
    foreach ($role in @('manager','worker')) {
        if ($services[$role].State -ne 'Stopped') { Stop-Service -Name $services[$role].Name -ErrorAction Stop }
    }
    $services = Get-AccessServices $Root $Name
    foreach ($role in @('worker','manager')) {
        if ($services[$role].State -ne 'Stopped') { throw "Service $($services[$role].Name) has not stopped; retry when stopped." }
    }
    foreach ($role in @('worker','manager')) {
        $account = $accounts[$role]
        $password = Ensure-AccessUser $account "Laoban local $role access $AccessName" -Repair
        if ($role -eq 'manager') {
            $admins = Get-LocalGroup -SID 'S-1-5-32-544'
            Ensure-AccessMembership $admins.Name $account
        } else {
            $principal = "*" + (Get-LocalUser -Name $account).SID.Value
            Grant-AccessFolder $Root @("${principal}:(OI)(CI)RX")
            foreach ($path in @('cache','worker-run',"services\service-laoban-worker-$Name\logs")) {
                Grant-AccessFolder (Join-Path $Root $path) @("${principal}:(OI)(CI)M")
            }
        }
        Set-AccessServiceIdentity $services[$role] $account $password
    }
}
