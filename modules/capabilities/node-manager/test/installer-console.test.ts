import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const docs=join(__dirname,'../../../../docs');
const installer=join(docs,'worker/install-laoban.ps1');
const bootstrap=join(docs,'worker/bootstrap.ps1');
const shell=process.platform==='win32'?'powershell.exe':'pwsh';
const available=process.platform==='win32'||spawnSync(shell,['-NoProfile','-Command','exit 0']).status===0;
const quote=(s:string)=>"'"+s.replace(/'/g,"''")+"'";
const run=(script:string)=>{
    const result=spawnSync(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
        {encoding:'utf8',timeout:30_000});
    assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
    return result.stdout;
};

test('the shared installer suppresses progress, keeps command shims and updates the current shell',async()=>{
    const script=await readFile(installer,'utf8'),launcher=await readFile(bootstrap,'utf8');
    assert.match(script,/-RedirectStandardOutput \$stdout -RedirectStandardError \$stderr/);
    assert.match(script,/\$result.ExitCode -ne 0/);
    assert.match(script,/--no-progress','--color=false/);
    assert.match(script,/Enable-LaobanCommandShims \$bin/);
    assert.match(script,/\$env:Path = Prepend-LaobanPath \$bin \$env:Path/);
    assert.match(launcher,/Get-Command \$name -ErrorAction Stop/);
    assert.match(launcher,/\$paths = \$bin \+ ';'/);
    assert.match(launcher,/\$ProgressPreference = 'SilentlyContinue'/);
    assert.doesNotMatch(script+launcher,/Set-ExecutionPolicy|ExecutionPolicy Bypass|Open a new terminal/);
});

test('WinGet progress is hidden on success, failure gives bounded diagnostics and temporary files are removed',{skip:!available},()=>{
    const output=run(String.raw`
$ErrorActionPreference = 'Stop'
. `+quote(installer)+String.raw`
$script:exit = 0
$script:outputPath = $null
function Start-Process {
    param($FilePath,$ArgumentList,[switch]$NoNewWindow,[switch]$Wait,[switch]$PassThru,$RedirectStandardOutput,$RedirectStandardError)
    if ($FilePath -ne 'winget.exe' -or -not $Wait -or -not $PassThru) { throw 'unexpected process launch' }
    $script:outputPath = $RedirectStandardOutput
    [IO.File]::WriteAllText($RedirectStandardOutput, "NOISY-SPINNER" + [char]13 + [char]27 + "[2K" + "123")
    [IO.File]::WriteAllText($RedirectStandardError, 'certificate failure')
    [pscustomobject]@{ExitCode=$script:exit}
}
Invoke-QuietWinget @('install')
if (Test-Path (Split-Path $script:outputPath)) { throw 'temporary output was retained' }
$script:exit = 17
try {
    Invoke-QuietWinget @('install')
    throw 'expected failure'
} catch {
    if ($_.Exception.Message -notmatch 'winget.exe returned 17.*') { throw }
    if ($_.Exception.Message -notmatch 'certificate failure') { throw }
    if ($_.Exception.Message.Contains([string][char]27)) { throw 'terminal escape leaked' }
}
if (Test-Path (Split-Path $script:outputPath)) { throw 'temporary output was retained after failure' }
`);
    assert.doesNotMatch(output,/NOISY-SPINNER|certificate failure/);
});

test('owned command shims can be repaired repeatedly; unrelated scripts and execution policy are untouched',{skip:!available},()=>{
    run(String.raw`
$ErrorActionPreference = 'Stop'
. `+quote(installer)+String.raw`
$root = Join-Path ([IO.Path]::GetTempPath()) ('laoban-shims-' + [Guid]::NewGuid())
New-Item -ItemType Directory $root | Out-Null
try {
    foreach ($file in @('laoban.cmd','pnpm.cmd','laoban.ps1','pnpm.ps1','other.ps1')) {
        [IO.File]::WriteAllText((Join-Path $root $file),'original')
    }
    # Refuse a partial installation before removing any shim.
    Remove-Item (Join-Path $root 'pnpm.cmd')
    try { Enable-LaobanCommandShims $root; throw 'expected incomplete installation' }
    catch { if ($_.Exception.Message -notmatch 'Missing installed command') { throw } }
    if (-not (Test-Path (Join-Path $root 'laoban.ps1'))) { throw 'changed partial install' }
    [IO.File]::WriteAllText((Join-Path $root 'pnpm.cmd'),'original')
    Enable-LaobanCommandShims $root
    Enable-LaobanCommandShims $root
    $files = (Get-ChildItem $root).Name | Sort-Object
    if (($files -join '|') -ne 'laoban.cmd|other.ps1|pnpm.cmd') { throw "Unexpected files: $files" }
    foreach ($file in $files) {
        if ([IO.File]::ReadAllText((Join-Path $root $file)) -ne 'original') { throw 'changed retained file' }
    }
    if ((Prepend-LaobanPath $root "old;$root;other;$root") -ne "$root;old;other") { throw 'PATH not prioritized' }
    if ($env:OS -eq 'Windows_NT') {
        $env:Path = Prepend-LaobanPath $root $env:Path
        foreach ($name in @('laoban','pnpm')) {
            if ((Get-Command $name).Source -ne (Join-Path $root "$name.cmd")) { throw 'bare command not resolved to cmd shim' }
        }
        # Model the caller that was waiting for a different elevated process.
        # The original session does not start a new shell or change policy.
        $env:ProgramFiles = $root
        $bin = Join-Path $root 'LaobanTools\node_modules\.bin'
        New-Item -ItemType Directory -Path $bin -Force | Out-Null
        foreach ($name in @('laoban','pnpm')) {
            [IO.File]::WriteAllText((Join-Path $bin "$name.cmd"),'new')
        }
        . `+quote(bootstrap)+String.raw`
        Update-BootstrapPath
        foreach ($name in @('laoban','pnpm')) {
            if ((Get-Command $name).Source -ne (Join-Path $bin "$name.cmd")) { throw 'caller PATH was not refreshed' }
        }
    }
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
`);
});
