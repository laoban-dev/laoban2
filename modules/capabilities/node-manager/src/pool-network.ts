import type {PoolAccount,PoolNetwork,PoolShare} from '@laoban/manager';
import {runPoolPowerShell} from './pool-powershell';
import type {PowerShellInput} from './pool-powershell';

const administrator=`
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Elevation required' }
`;
export async function windowsAdministrator(run:PowerShellInput=runPoolPowerShell):Promise<boolean>{
    const answer=await run('Check administrator privileges',
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',{},'safe');
    if(!/^(true|false)$/i.test(answer))throw Error('Could not determine Windows administrator privileges');
    return answer.toLowerCase()==='true';
}
const protectDirectory=`
if ((Get-Item -LiteralPath $p.directory -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse point' }
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
foreach ($sid in (@('S-1-5-18','S-1-5-32-544',$identity.User.Value) | Select-Object -Unique)) {
 $rule=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow')
 $acl.AddAccessRule($rule)
}
$acl.SetOwner($identity.User)
Set-Acl -LiteralPath $p.directory -AclObject $acl
`;
export async function protectPoolDirectory(directory:string,run=runPoolPowerShell){
    await run('Protect pool directory',administrator+protectDirectory,{directory},'safe');
}
const findShare=`
$s=Get-SmbShare -Name $p.name -ErrorAction SilentlyContinue
if ($s -and ($s.Path -ne $p.directory -or $s.Description -ne $p.owner)) { throw 'Foreign share' }
`;
const ensureShare=administrator+findShare+`
if (-not $s) {
 New-SmbShare -Name $p.name -Path $p.directory -Description $p.owner -FullAccess $identity.Name -EncryptData $true -CachingMode None | Out-Null
} elseif (-not $s.EncryptData -or $s.CachingMode -ne 'None') { throw 'Share security settings changed' }
`;
const firewallLookup=`
$f=Get-NetFirewallRule -Name $p.owner -ErrorAction SilentlyContinue
if ($f -and $f.Description -ne $p.owner) { throw 'Foreign firewall rule' }
`;
const firewallMatches=`
$matches=$false
if ($f) {
 $port=$f | Get-NetFirewallPortFilter
 $address=$f | Get-NetFirewallAddressFilter
 $matches=($f.Enabled -eq 'True' -and $f.Direction -eq 'Inbound' -and $f.Action -eq 'Allow' -and $f.Profile -eq 'Private' -and $port.Protocol -eq 'TCP' -and $port.LocalPort -eq '445' -and @($address.RemoteAddress).Count -eq 1 -and $address.RemoteAddress -eq 'LocalSubnet')
}
`;
const accountLookup=`
$a=Get-LocalUser -Name $p.name -ErrorAction SilentlyContinue
if ($a -and $a.Description -ne $p.owner) { throw 'Foreign local account' }
`;
const ensureAccount=administrator+accountLookup+`
if (-not $a) {
 $a=New-LocalUser -Name $p.name -Password (ConvertTo-SecureString $p.password -AsPlainText -Force) -Description $p.owner -AccountNeverExpires -PasswordNeverExpires -UserMayNotChangePassword
} elseif (-not $a.Enabled) { Enable-LocalUser -Name $p.name }
$principal=$env:COMPUTERNAME+'\\'+$p.name
foreach ($share in $p.shares) {
 $s=Get-SmbShare -Name $share.name
 if ($s.Path -ne $share.directory -or $s.Description -ne $p.owner -or -not $s.EncryptData) { throw 'Unexpected share' }
 Grant-SmbShareAccess -Name $share.name -AccountName $principal -AccessRight Change -Force | Out-Null
 $acl=Get-Acl -LiteralPath $share.directory
 $rule=[Security.AccessControl.FileSystemAccessRule]::new($a.SID,'Modify','ContainerInherit,ObjectInherit','None','Allow')
 $acl.SetAccessRule($rule)
 Set-Acl -LiteralPath $share.directory -AclObject $acl
}
`;

export function windowsPoolNetwork(run:PowerShellInput=runPoolPowerShell):PoolNetwork{
    const shareInput=(s:PoolShare,owner:string)=>({...s,owner});
    return {
        ensureShare:async(s,owner)=>{await run('Create or verify SMB share '+s.name,ensureShare,shareInput(s,owner),'safe');},
        inspectShare:async(s,owner)=>(await run('Inspect SMB share '+s.name,findShare+
            "if ($s -and $s.EncryptData -and $s.CachingMode -eq 'None') { 'true' } else { 'false' }",shareInput(s,owner)))==='true',
        removeShare:async(s,owner)=>{await run('Remove SMB share '+s.name,administrator+findShare+
            'if ($s) { Remove-SmbShare -Name $p.name -Force }',shareInput(s,owner),'safe');},
        ensureFirewall:async owner=>{await run('Configure private network SMB firewall',administrator+firewallLookup+firewallMatches+`
if (-not $f) { New-NetFirewallRule -Name $p.owner -DisplayName 'Laoban worker pool SMB' -Description $p.owner -Direction Inbound -Action Allow -Protocol TCP -LocalPort 445 -RemoteAddress LocalSubnet -Profile Private | Out-Null }
elseif (-not $matches) { throw 'Firewall rule settings changed' }
`,{owner},'safe');},
        inspectFirewall:async owner=>(await run('Inspect private network SMB firewall',firewallLookup+firewallMatches+
            "if ($matches) { 'true' } else { 'false' }",{owner}))==='true',
        removeFirewall:async owner=>{await run('Remove pool firewall rule',administrator+firewallLookup+'if ($f) { Remove-NetFirewallRule -Name $p.owner }',{owner},'safe');},
        ensureAccount:async(a:PoolAccount)=>{await run('Provision restricted SMB account '+a.name,ensureAccount,a);},
        inspectAccount:async(a:PoolAccount)=>(await run('Inspect restricted SMB account '+a.name,accountLookup+`
$ok=[bool]($a -and $a.Enabled)
if ($ok) {
 $principal=$env:COMPUTERNAME+'\\'+$p.name
 foreach ($share in $p.shares) {
  $s=Get-SmbShare -Name $share.name
  if ($s.Path -ne $share.directory -or $s.Description -ne $p.owner) { throw 'Unexpected share' }
  $grant=Get-SmbShareAccess -Name $share.name | Where-Object { $_.AccountName -eq $principal -and $_.AccessRight -eq 'Change' -and $_.AccessControlType -eq 'Allow' }
  $rule=(Get-Acl -LiteralPath $share.directory).GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]) | Where-Object { $_.IdentityReference -eq $a.SID -and $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Modify) -eq [Security.AccessControl.FileSystemRights]::Modify }
  if (-not $grant -or -not $rule) { $ok=$false }
 }
}
if ($ok) { 'true' } else { 'false' }
`,{name:a.name,owner:a.owner,shares:a.shares}))==='true',
        disableAccount:async(a:PoolAccount)=>{await run('Disable pool SMB account '+a.name,administrator+accountLookup+'if ($a -and $a.Enabled) { Disable-LocalUser -Name $p.name }',{name:a.name,owner:a.owner});}
    };
}
