import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const installer=join(__dirname,'../../../../docs/worker/install-laoban.ps1');

test('both prerequisite installations restrict WinGet to the community source and retain certificate checks',async()=>{
    const script=await readFile(installer,'utf8');
    assert.match(script,/command='node\.exe';id='OpenJS\.NodeJS\.LTS'/);
    assert.match(script,/command='git\.exe';id='Git\.Git'/);
    assert.match(script,/\$arguments = @\('install','--id',\$tool\.id,'--exact','--source','winget','--scope','machine'/);
    assert.match(script,/Invoke-Checked winget\.exe \$arguments/);
    assert.match(script,/Write-Host \('Installing ' \+ \$tool\.id/);
    assert.match(script,/Installing \$\(\$tool\.id\) from WinGet failed/);
    assert.doesNotMatch(script,/--ignore-security-hash|--ignore-warnings|SkipCertificateCheck|BypassCertificatePinning/i);
});

const shell=process.platform==='win32'?'powershell.exe':'pwsh';
const available=process.platform==='win32'||spawnSync(shell,['-NoProfile','-Command','exit 0']).status===0;

test('missing tools install through one source; rerun skips installed tools and failures stop immediately',{skip:!available},()=>{
    const command=String.raw`
$ErrorActionPreference = 'Stop'
. '`+installer.replace(/'/g,"''")+String.raw`'
$script:installed = @{}
$script:calls = [System.Collections.Generic.List[string]]::new()
$script:fail = $false
function Get-Command($Name,$ErrorAction) {
    if ($script:installed[$Name]) { @{ Source=$Name } }
}
function Get-LaobanPrerequisites { 'ready' }
function Invoke-Checked([string]$Executable,[string[]]$Arguments) {
    if ($Executable -ne 'winget.exe') { throw 'unexpected executable' }
    if (($Arguments -join ' ') -notmatch '^install --id (OpenJS\.NodeJS\.LTS|Git\.Git) --exact --source winget --scope machine ') {
        throw "Unexpected options: $Arguments"
    }
    $id = $Arguments[2]
    $script:calls.Add($id)
    if ($script:fail) { throw 'simulated source error' }
    $tool = if ($id -eq 'Git.Git') { 'git.exe' } else { 'node.exe' }
    $script:installed[$tool] = $true
}
Install-LaobanPrerequisites
Install-LaobanPrerequisites
if (($script:calls -join '|') -ne 'OpenJS.NodeJS.LTS|Git.Git') { throw 'Unexpected install or rerun' }
$script:installed.Clear()
$script:calls.Clear()
$script:fail = $true
try { Install-LaobanPrerequisites; throw 'Should fail' }
catch { if ($_.Exception.Message -notmatch 'Installing OpenJS.NodeJS.LTS from WinGet failed: simulated source error') { throw } }
if (($script:calls -join '|') -ne 'OpenJS.NodeJS.LTS') { throw 'Continued after failed installation' }
`;
    const result=spawnSync(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],
        {encoding:'utf8',timeout:30_000});
    assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
});
