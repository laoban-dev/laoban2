import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {installationScript,quotePowerShell} from '../src';

// This exercises the shipped PowerShell functions under Windows PowerShell,
// with OS mutation commands replaced by test doubles. It never changes real
// accounts, shares or services, even if run from an elevated terminal.
test('Windows access workflow grants separate roles and configures both service accounts before start',{skip:process.platform!=='win32'},async()=>{
    const path=await installationScript('access.ps1');
    const script=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
try {
    $source=[IO.File]::ReadAllText(`+quotePowerShell(path)+String.raw`)
    . ([ScriptBlock]::Create($source))
    # Compile the embedded LSA adapter without invoking it or granting rights.
    $typeSource=[regex]::Match($source,"(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@").Groups[1].Value
    Add-Type -TypeDefinition $typeSource
    $calls=[System.Collections.Generic.List[string]]::new()
    function Ensure-AccessGroup($Name) { $calls.Add("group:$Name") }
    function Ensure-ShareRole($Share,$Principal) { $calls.Add("share:$($Share):$Principal") }
    function Grant-AccessFolder($Path,$Rules) { $calls.Add("folder:$($Path):$($Rules -join '|')") }
    function Ensure-AccessUser($Account,$Description,[switch]$Repair) {
        $calls.Add("account:$($Account):$Repair")
        ConvertTo-SecureString 'not-a-real-password' -AsPlainText -Force
    }
    function Ensure-AccessMembership($Group,$Account) { $calls.Add("member:$($Group):$Account") }
    function Get-LocalGroup($SID) { @{Name='Administrators'} }
    function Get-LocalUser($Name) { @{SID=@{Value='S-1-5-21-1000'}} }
    function Set-AccessServiceIdentity($Service,$Account,$Password) { $calls.Add("service:$($Service.Name):$Account"); $Password.Dispose() }
    function Get-AccessServices($Root,$Name) {
        @{worker=@{Name='laoban-worker-'+$Name;StartName='NT AUTHORITY\NetworkService';State='Stopped'};
          manager=@{Name='laoban-manager-'+$Name;StartName='LocalSystem';State='Stopped'}}
    }
    function Stop-Service($Name) { throw 'Unexpected stop of a stopped service' }
    $root=Join-Path ([IO.Path]::GetTempPath()) ('laoban-access-test-'+[Guid]::NewGuid())
    try {
        New-Item -ItemType Directory -Path $root | Out-Null
        Set-HostAccess $root
        Add-HostAccess worker01
        Set-WorkerAccess $root 'testpc' 'worker01'
        if (@($calls | Where-Object { $_ -like 'share:worker-management:*Build Workers' }).Count) { throw 'Worker granted management access' }
        if (@($calls | Where-Object { $_ -like 'share:worker-communication:*' }).Count -ne 2) { throw 'Both communication roles are required' }
        if ($calls -notcontains 'member:Build Workers:lbw-worker01' -or $calls -notcontains 'member:Build Managers:lbm-worker01') { throw 'Host membership missing' }
        if ($calls -notcontains 'member:Administrators:lbm-worker01' -or $calls -contains 'member:Administrators:lbw-worker01') { throw 'Incorrect local privilege' }
        if ($calls -notcontains 'service:laoban-worker-testpc:lbw-worker01' -or $calls -notcontains 'service:laoban-manager-testpc:lbm-worker01') { throw 'Service identities missing' }
        if (@($calls | Where-Object { $_ -like 'folder:*manager-private*' }).Count) { throw 'Worker private trust permissions changed' }
        [Console]::WriteLine('WORKGROUP_ACCESS_CHECKS_PASSED')
    } finally { Remove-Item -LiteralPath $root -Recurse -Force }
    exit 0
} catch { [Console]::Error.WriteLine($_.Exception.Message); [Console]::Error.WriteLine($_.ScriptStackTrace); exit 1 }
`;
    const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{encoding:'utf8',timeout:60_000});
    assert.equal(result.error,undefined);
    assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
    assert.match(result.stdout,/^WORKGROUP_ACCESS_CHECKS_PASSED\r?$/m);
});
