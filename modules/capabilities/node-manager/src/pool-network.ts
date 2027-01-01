import type {PoolAccount,PoolNetwork,PoolShare} from '@laoban/manager';
import {runPoolPowerShell,runInteractivePoolPowerShell} from './pool-powershell';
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

export const poolRoleNames={worker:'Laoban Workers',manager:'Laoban Managers'} as const;
export type PoolRole=keyof typeof poolRoleNames;

/** Windows groups, not Laoban-managed credentials. Management root is readable;
 * only the managers subdirectory is writable. The host retains the trust keys. */
export async function setupPoolRoles(pool:{owner:string;communication:PoolShare;management:PoolShare},run:PowerShellInput=runPoolPowerShell):Promise<void>{
    await run('Configure worker and manager Windows roles',administrator+String.raw`
foreach ($name in @($p.worker,$p.manager)) {
 $group=Get-LocalGroup -Name $name -ErrorAction SilentlyContinue
 if ($group -and $group.Description -ne $p.owner) { throw "Foreign group: $name" }
 if (-not $group) { New-LocalGroup -Name $name -Description $p.owner | Out-Null }
}
function Grant-Directory($directory,$group,$rights) {
 $acl=Get-Acl -LiteralPath $directory
 $sid=(Get-LocalGroup -Name $group).SID
 $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,$rights,'ContainerInherit,ObjectInherit','None','Allow')
 $acl.SetAccessRule($rule)
 Set-Acl -LiteralPath $directory -AclObject $acl
}
foreach ($share in @($p.communication,$p.management)) {
 $s=Get-SmbShare -Name $share.name
 if ($s.Path -ne $share.directory -or $s.Description -ne $p.owner -or -not $s.EncryptData) { throw 'Unexpected share' }
}
$workers=$env:COMPUTERNAME+'\'+$p.worker
$managers=$env:COMPUTERNAME+'\'+$p.manager
Grant-SmbShareAccess -Name $p.communication.name -AccountName $workers,$managers -AccessRight Change -Force | Out-Null
Grant-SmbShareAccess -Name $p.management.name -AccountName $managers -AccessRight Change -Force | Out-Null
Grant-Directory $p.communication.directory $p.worker 'Modify'
Grant-Directory $p.communication.directory $p.manager 'Modify'
Grant-Directory $p.management.directory $p.manager 'ReadAndExecute'
# The management trust directory must not be replaceable by non-administrators.
$acl=Get-Acl -LiteralPath $p.management.directory
$owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
$trusted=@('S-1-5-18','S-1-5-32-544',$owner,$identity.User.Value)
foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
 if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted -and
     ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]'Write,Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership')) {
  throw 'Management root has a legacy or unexpected writable identity. Remove that grant before enabling remote service management.'
 }
}
$directory=Join-Path $p.management.directory 'managers'
New-Item -ItemType Directory -Path $directory -Force | Out-Null
if ((Get-Item -LiteralPath $directory -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Management directory is a reparse point' }
Grant-Directory $directory $p.manager 'Modify'
$trust=Join-Path $p.management.directory 'trust'
New-Item -ItemType Directory -Path $trust -Force | Out-Null
if ((Get-Item -LiteralPath $trust -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Trust directory is a reparse point' }
$managerSid=(Get-LocalGroup -Name $p.manager).SID
function Lock-Trust($path,$directory) {
 $inherit=if ($directory) { 'ContainerInherit,ObjectInherit' } else { 'None' }
 $acl=if ($directory) { New-Object Security.AccessControl.DirectorySecurity } else { New-Object Security.AccessControl.FileSecurity }
 $acl.SetAccessRuleProtection($true,$false)
 foreach ($sid in (@('S-1-5-18','S-1-5-32-544',$identity.User.Value) | Select-Object -Unique)) {
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl',$inherit,'None','Allow'))
 }
 $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($managerSid,'ReadAndExecute',$inherit,'None','Allow'))
 $acl.SetOwner($identity.User)
 Set-Acl -LiteralPath $path -AclObject $acl
}
Lock-Trust $trust $true
foreach ($file in Get-ChildItem -LiteralPath $trust -Force) {
 if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected trust directory content' }
 Lock-Trust $file.FullName $false
}
`,{...pool,...poolRoleNames},'safe');
}
export async function grantPoolRole(pool:{owner:string},role:PoolRole,principal:string,run:PowerShellInput=runPoolPowerShell):Promise<void>{
    if(!Object.hasOwn(poolRoleNames,role)||!principal.trim())throw Error('Specify worker or manager and an existing Windows identity');
    await run('Grant Windows role '+role,administrator+String.raw`
$group=Get-LocalGroup -Name $p.group
if ($group.Description -ne $p.owner) { throw 'Foreign group' }
$principal=if ($p.principal.StartsWith('.\')) { $env:COMPUTERNAME+$p.principal.Substring(1) } else { $p.principal }
$sid=([Security.Principal.NTAccount]::new($principal)).Translate([Security.Principal.SecurityIdentifier])
$admins=Get-LocalGroup -SID 'S-1-5-32-544'
if (Get-LocalGroupMember -Group $admins | Where-Object { $_.SID -eq $sid }) { throw 'Use a restricted Windows identity, not an administrator' }
$other=Get-LocalGroup -Name $p.other
if (Get-LocalGroupMember -Group $other | Where-Object { $_.SID -eq $sid }) { throw 'Use separate Windows identities for worker and manager roles' }
if (-not (Get-LocalGroupMember -Group $group | Where-Object { $_.SID -eq $sid })) {
 Add-LocalGroupMember -Group $group -Member $principal
}
`,{owner:pool.owner,group:poolRoleNames[role],other:poolRoleNames[role==='worker'?'manager':'worker'],principal},'safe');
}

/** Optional workgroup convenience; creates an ordinary Windows principal,
 * with a Windows password prompt and no Laoban password record. */
export async function createPoolRoleAccount(pool:{owner:string},role:PoolRole,name:string,run:PowerShellInput=runInteractivePoolPowerShell):Promise<string>{
    if(!Object.hasOwn(poolRoleNames,role)||! /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,19}$/.test(name))throw Error('Choose a Windows local account name and worker or manager role');
    await run('Create Windows role account',administrator+String.raw`
$group=Get-LocalGroup -Name $p.group
if ($group.Description -ne $p.owner) { throw 'Foreign group' }
if (Get-LocalUser -Name $p.name -ErrorAction SilentlyContinue) { throw 'Account already exists; omit --create to grant its role' }
$password=Read-Host "Windows password for $($p.name)" -AsSecureString
if ($password.Length -eq 0) { throw 'A Windows account requires a password' }
try { New-LocalUser -Name $p.name -Password $password -Description 'Restricted Windows SMB identity' | Out-Null }
finally { $password.Dispose() }
`,{owner:pool.owner,group:poolRoleNames[role],name});
    return '.\\'+name;
}
