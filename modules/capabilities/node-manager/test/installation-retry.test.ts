import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const docs=join(__dirname,'../../../../docs/worker');
const worker=join(docs,'install-laoban-worker.ps1'),installer=join(docs,'install-laoban.ps1');
const shell=process.platform==='win32'?'powershell.exe':'pwsh';
const available=process.platform==='win32'||spawnSync(shell,['-NoProfile','-Command','exit 0']).status===0;
const quote=(s:string)=>"'"+s.replace(/'/g,"''")+"'";

test('managed setup uses the recovery selection for the exact manager package and both recorded versions',async()=>{
    const script=await readFile(worker,'utf8');
    assert.match(script,/\$selection = Get-ManagedManagerSelection \$Root \$Name \$WorkerAccount \$CommunicationDirectory \$LaobanVersion/);
    assert.match(script,/\$ManagerVersion = \$selection.version/);
    assert.match(script,/\$recoverManager = \$selection.recover/);
    assert.match(script,/Write-JsonOnce \$bootstrapPath \$bootstrapRecord -AllowManagerVersionChange:\$recoverManager/);
    assert.match(script,/Install-Pinned '@laoban\/worker-manager' \$ManagerVersion \$managerPrefix \$toolchain -AllowUpgrade:\$recoverManager/);
    assert.match(script,/Write-JsonOnce \$config \$configuration -AllowManagerVersionChange:\$recoverManager/);
    assert.doesNotMatch(script,/Remove-Service|Stop-Service|sc\.exe delete/);
});

test('worker retry promotes a failed manager, resumes an interrupted upgrade and protects working or foreign services',{skip:!available},()=>{
    const command=String.raw`
$ErrorActionPreference='Stop'
try {
    . `+quote(installer)+String.raw`
    # Execute the actual worker installer functions, without running elevation,
    # SMB or npm against this test host. Do not reimplement selection in tests.
    $tokens=$null; $parseErrors=$null
    $ast=[System.Management.Automation.Language.Parser]::ParseFile(`+quote(worker)+String.raw`,[ref]$tokens,[ref]$parseErrors)
    if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
    foreach ($function in $ast.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst]},$false)) {
        . ([ScriptBlock]::Create($function.Extent.Text))
    }
    function Assert-Equal($actual,$expected) {
        if ($actual -cne $expected) { throw "Expected $expected; got $actual" }
    }
    $root=Join-Path ([IO.Path]::GetTempPath()) ('laoban-worker-retry-'+[Guid]::NewGuid())
    New-Item -ItemType Directory -Path $root | Out-Null
    try {
        $name='worker1'; $account='NetworkService'; $directory='\\DEVPC\worker-communication'
        $bootPath=Join-Path $root 'bootstrap.json'; $managerPath=Join-Path $root 'manager.json'
        $bootstrap=[ordered]@{name=$name;workerAccount=$account;mode='windows-filesystem';managerVersion='2.4.7'}
        $config=[ordered]@{name=$name;workerAccount=$account;poolAccess='windows';accessMode='filesystem';communication=$directory;managerVersion='2.4.7'}
        $script:services=@{}; $script:process=$false; $script:queryError=$false
        function Get-CimInstance {
            param($ClassName,$Filter,$ErrorAction)
            if ($script:queryError) { throw 'SCM query failed' }
            if ($ClassName -eq 'Win32_Process') {
                if ($script:process) { @{CommandLine="node.exe $root/manager/entry.js"} }
            } elseif ($Filter -match "^Name='(.+)'$") {
                $script:services[$Matches[1]]
            } else { throw "Unexpected CIM query: $ClassName $Filter" }
        }
        function Select-Manager([string]$version='2.4.8') {
            Get-ManagedManagerSelection $root $name $account $directory $version
        }
        $selection=Select-Manager
        Assert-Equal $selection.version '2.4.8'; Assert-Equal $selection.recover $false
        Write-JsonOnce $bootPath $bootstrap
        $selection=Select-Manager
        Assert-Equal $selection.version '2.4.8'; Assert-Equal $selection.recover $true
        Write-JsonOnce $managerPath $config
        # A partial install may already have registered one stopped service.
        $id='laoban-worker-worker1'
        $servicePath=Join-Path $root "services\service-$id\service.exe"
        $script:services[$id]=@{State='Stopped';PathName=('"'+$servicePath+'"')}
        $selection=Select-Manager
        Assert-Equal $selection.version '2.4.8'; Assert-Equal $selection.recover $true
        $bootstrap.managerVersion=$selection.version
        Write-JsonOnce $bootPath $bootstrap -AllowManagerVersionChange
        # Simulate a failed npm/install step before the second record advances.
        Assert-Equal ((Get-Content $managerPath -Raw | ConvertFrom-Json).managerVersion) '2.4.7'
        $selection=Select-Manager
        Assert-Equal $selection.version '2.4.8'; Assert-Equal $selection.recover $true
        $prefix=Join-Path $root 'manager'
        $manifest=Join-Path $prefix 'node_modules\@laoban\worker-manager\package.json'
        New-Item -ItemType Directory -Path (Split-Path $manifest) -Force | Out-Null
        @{name='@laoban/worker-manager';version='2.4.7'} | ConvertTo-Json | Set-Content $manifest
        $script:installs=0
        $script:failInstall=$true
        function Invoke-Checked([string]$Executable,[string[]]$Arguments) {
            if ($Arguments[-1] -ne '@laoban/worker-manager@2.4.8' -or $Arguments -notcontains '--save-exact') { throw 'Expected exact manager release' }
            $script:installs++
            if ($script:failInstall) { throw 'simulated npm failure' }
            @{name='@laoban/worker-manager';version='2.4.8'} | ConvertTo-Json | Set-Content $manifest
        }
        try {
            Install-Pinned '@laoban/worker-manager' $selection.version $prefix @{node='node';npmCli='npm'} -AllowUpgrade:$selection.recover
            throw 'expected npm failure'
        } catch { if ($_.Exception.Message -ne 'simulated npm failure') { throw } }
        Assert-Equal ((Get-Content $manifest -Raw | ConvertFrom-Json).version) '2.4.7'
        $script:failInstall=$false
        $selection=Select-Manager
        $pkg=Install-Pinned '@laoban/worker-manager' $selection.version $prefix @{node='node';npmCli='npm'} -AllowUpgrade:$selection.recover
        Assert-Equal $pkg.version '2.4.8'; Assert-Equal $script:installs 2
        $config.managerVersion=$selection.version
        Write-JsonOnce $managerPath $config -AllowManagerVersionChange
        Write-JsonOnce $managerPath $config -AllowManagerVersionChange
        Assert-Equal (Select-Manager '2.4.7').version '2.4.8'
        $before=Get-Content $managerPath -Raw
        $config.communication='\\OTHER\worker-communication'
        try { Write-JsonOnce $managerPath $config -AllowManagerVersionChange; throw 'unexpected change' }
        catch { if ($_.Exception.Message -notmatch 'Existing configuration differs') { throw } }
        Assert-Equal (Get-Content $managerPath -Raw) $before
        $script:services[$id].State='Running'
        $selection=Select-Manager '2.4.9'
        Assert-Equal $selection.version '2.4.8'; Assert-Equal $selection.recover $false
        $script:services[$id].State='Stopped'
        $script:process=$true
        try { Select-Manager '2.4.9'; throw 'expected process refusal' }
        catch { if ($_.Exception.Message -notmatch 'Laoban is running') { throw } }
        $script:process=$false
        $script:services[$id].PathName='C:\foreign.exe'
        try { Select-Manager '2.4.9'; throw 'expected ownership refusal' }
        catch { if ($_.Exception.Message -notmatch 'belongs to another executable') { throw } }
        $script:services[$id].PathName=$servicePath
        $script:queryError=$true
        try { Select-Manager '2.4.9'; throw 'expected query failure' }
        catch { if ($_.Exception.Message -ne 'SCM query failed') { throw } }
        $script:queryError=$false
        $state=Join-Path $root 'state.json'
        Set-Content $state '{"version":"2.4.8","desiredRunning":true,"pending":{"target":"2.4.9"}}'
        Assert-Equal (Select-Manager '2.4.9').recover $false
        Set-Content $state '{"version":"2.4.8","desiredRunning":false}'
        Assert-Equal (Select-Manager '2.4.9').recover $false
        Remove-Item $state
        New-Item -ItemType Directory -Path (Join-Path $root 'worker-run') | Out-Null
        Set-Content (Join-Path $root 'worker-run\ready.json') '{"id":"worker-verified"}'
        $selection=Select-Manager '2.4.9'
        Assert-Equal $selection.version '2.4.8'; Assert-Equal $selection.recover $false
        Assert-Equal (Get-Content $managerPath -Raw) $before
    } finally { Remove-Item $root -Recurse -Force }
    Write-Output 'RETRY-TEST-COMPLETE'
    exit 0
} catch { Write-Output $_.Exception.Message; exit 1 }
`;
    const result=spawnSync(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],
        {encoding:'utf8',timeout:30_000});
    assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
    assert.match(result.stdout,/RETRY-TEST-COMPLETE/);
});
