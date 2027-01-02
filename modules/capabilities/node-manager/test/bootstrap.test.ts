import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const docs=join(__dirname,'../../../../docs');
const source=(name:string)=>readFile(join(docs,name),'utf8');
const entrypoints=[['install','Install'],['host','Host'],['worker','Worker']] as const;

test('quick start offers exactly three copyable HTTPS commands, each backed by a published entry point',async()=>{
    const guide=await source('worker-installation.md');
    assert.deepEqual([...guide.matchAll(/\x60\x60\x60powershell\n(irm https:[^\n]+)\n\x60\x60\x60/g)].map(m=>m[1]),
        entrypoints.map(([name])=>'irm https://laoban.dev/'+name+'.ps1 | iex'));
    assert.match(guide,/worker-troubleshooting.html/);
    assert.match(guide,/laoban admin worker access add worker01/);
    assert.match(guide,/laoban admin worker setup --access worker01/);
    assert.ok(guide.indexOf('laoban admin worker access add worker01')<guide.indexOf('irm https://laoban.dev/worker.ps1 | iex'));
    assert.match(guide,/worker-copy.js/);
    for(const [name,mode] of entrypoints){
        const wrapper=await source(name+'.ps1');
        assert.match(wrapper,/https:\/\/laoban\.dev\/worker\/bootstrap\.ps1/);
        assert.match(wrapper,new RegExp('-Mode '+mode+'\\b'));
        assert.match(wrapper,/-MaximumRedirection 0 -ErrorAction Stop/);
        assert.match(wrapper,/\$ProgressPreference = 'SilentlyContinue'/);
        assert.doesNotMatch(wrapper,/winget|npm install|Start-Process|Set-ExecutionPolicy/);
    }
});

test('shared installer reuses existing toolchain and CLI without passwords or policy changes',async()=>{
    const bootstrap=await source('worker/bootstrap.ps1');
    assert.match(bootstrap,/Get-BootstrapScript 'install-laoban'/);
    assert.match(bootstrap,/Invoke-BootstrapLaoban @\('admin','worker','pool','init'\)/);
    assert.match(bootstrap,/Invoke-BootstrapLaoban @\('admin','worker','setup'\)/);
    assert.match(bootstrap,/-Verb RunAs.*-Wait -PassThru/);
    assert.match(bootstrap,/\$result.ExitCode -ne 0/);
    assert.match(bootstrap,/Windows services/);
    assert.ok(bootstrap.includes('--access\\s+<name>'));
    assert.ok(bootstrap.includes('Windows\\s+access\\s+managed\\s+separately'));
    assert.doesNotMatch(bootstrap,/Set-ExecutionPolicy|ExecutionPolicy Bypass|enrolment|--smb-user|WinSW|worker-manager|\$env:TEMP/i);
});

const shell=process.platform==='win32'?'powershell.exe':'pwsh';
const available=process.platform==='win32'||spawnSync(shell,['-NoProfile','-Command','exit 0']).status===0;
const psQuote=(s:string)=>"'"+s.replace(/'/g,"''")+"'";
const runPowerShell=(script:string)=>{
    const result=spawnSync(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
        {encoding:'utf8',timeout:30_000});
    assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
    assert.match(result.stdout,/BOOTSTRAP-COMPLETE/);
};

test('PowerShell executes all three entry points and the same orchestration; failure never proceeds to worker setup',{skip:!available},()=>{
    runPowerShell(String.raw`
$ErrorActionPreference = 'Stop'
try {
$docs = `+psQuote(docs)+String.raw`
function Assert-Sequence($actual,$expected) {
    if (($actual -join '|') -cne ($expected -join '|')) {
        throw "Expected $($expected -join '|'); got $($actual -join '|')"
    }
}
# Entry point scripts must actually invoke the same downloaded source.
function Invoke-RestMethod {
    param($Uri,$MaximumRedirection,$ErrorAction)
    if ($Uri -cne 'https://laoban.dev/worker/bootstrap.ps1') { throw "Unexpected URL $Uri" }
    'param($Mode) Write-Output $Mode'
}
foreach ($mode in @('Install','Host','Worker')) {
    $path = Join-Path $docs ($mode.ToLowerInvariant()+'.ps1')
    Assert-Sequence (& $path) @($mode)
}
. (Join-Path $docs 'worker/bootstrap.ps1')
$script:events = [System.Collections.Generic.List[string]]::new()
$script:administrator = $false
$script:failElevation = $false
$script:oldRelease = $false
function Test-BootstrapAdministrator { $script:administrator }
function Get-BootstrapScript($Name) {
    $script:events.Add("download:$Name")
    { $script:events.Add('install') }
}
function Invoke-BootstrapElevated($Action) {
    $script:events.Add("elevate:$Action")
    if ($script:failElevation) { throw 'Elevation failed' }
}
function Update-BootstrapPath { $script:events.Add('refresh') }
function Invoke-BootstrapLaoban([string[]]$Arguments) {
    $script:events.Add(($Arguments -join ' '))
    if ($Arguments -contains '--help' -and -not $script:oldRelease) { if ($Arguments -contains 'init') { ('Windows access managed'+[Environment]::NewLine+'separately') } else { 'Windows access managed separately; Windows services --access <name>' } }
}
Invoke-LaobanBootstrap Install
Assert-Sequence $script:events @('elevate:Install','refresh')
$script:events.Clear()
Invoke-LaobanBootstrap Host
Assert-Sequence $script:events @('elevate:Host','refresh')
$script:events.Clear()
Invoke-LaobanBootstrap Worker
Invoke-LaobanBootstrap Worker
Assert-Sequence $script:events @('elevate:Worker','refresh','elevate:Worker','refresh')
$script:events.Clear()
$script:failElevation = $true
try { Invoke-LaobanBootstrap Worker; throw 'Should fail' } catch { if ($_.Exception.Message -ne 'Elevation failed') { throw } }
Assert-Sequence $script:events @('elevate:Worker')
$script:events.Clear()
$script:failElevation = $false
$script:administrator = $true
$script:oldRelease = $true
try { Invoke-LaobanBootstrap Worker; throw 'Should fail' } catch { if ($_.Exception.Message -notmatch 'Publish the Laoban release supporting filesystem-only Windows services') { throw } }
Assert-Sequence $script:events @('download:install-laoban','install','refresh','admin worker setup --help')
$script:events.Clear()
$script:administrator = $true
$script:oldRelease = $false
Invoke-LaobanBootstrap Host $true
Assert-Sequence $script:events @('download:install-laoban','install','refresh','admin worker pool init --help','admin worker pool init')
$script:events.Clear()
$script:oldRelease = $false
Invoke-LaobanBootstrap Worker $true
Assert-Sequence $script:events @('download:install-laoban','install','refresh','admin worker setup --help','admin worker setup')
Write-Output 'BOOTSTRAP-COMPLETE'
exit 0
} catch { Write-Output $_.Exception.Message; exit 1 }
`);
});
