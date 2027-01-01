import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {value} from '@laoban/errors';
import {setupPoolRoles,grantPoolRole,createPoolRoleAccount,publishManagedPool,generateManagementKeys,
    setupWorker,poolBootstrapPath,poolServiceAccessPath,workerSetupPowerShellArgs,connectMachineShares,
    readAccessStatus,windowsAccessFile,verifyMachine,newerRelease} from '../src';
import type {Machine,ManagerAccess,Pool} from '../src';

async function fixture(t:{after:(fn:()=>Promise<void>)=>void}){
    const root=await mkdtemp(join(tmpdir(),'managed-install-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const management=join(root,'management'),communication=join(root,'communication');
    await mkdir(join(root,'worker-run'));await mkdir(join(root,'manager-private'));
    const m={root,name:'worker1',poolAccess:'windows',workerAccount:'NetworkService',communication,management,
        managementPublicKey:join(root,'control-public.pem'),evidencePrivateKey:join(root,'manager-private','evidence.pem')} as Machine;
    return m;
}

test('host role provisioning grants existing Windows identities without shared passwords or worker access to management',async()=>{
    const calls:{script:string;input:unknown}[]=[];
    const run=async(_op:string,script:string,input:unknown)=>{calls.push({script,input});return '';};
    const pool={owner:'owned',communication:{name:'worker-communication',directory:'C:/pool/communication',unc:'//host/worker-communication'},
        management:{name:'worker-management',directory:'C:/pool/management',unc:'//host/worker-management'}};
    await setupPoolRoles(pool,run);
    assert.match(calls[0]!.script,/Grant-Directory \$p.communication.directory \$p.worker 'Modify'/);
    assert.match(calls[0]!.script,/Grant-Directory \$p.management.directory \$p.manager 'ReadAndExecute'/);
    assert.match(calls[0]!.script,/Lock-Trust \$trust \$true/);
    assert.doesNotMatch(calls[0]!.script,/Grant-Directory \$p.management.directory \$p.worker/);
    await grantPoolRole(pool,'worker','DEVPC\\worker1',run);
    assert.deepEqual(calls[1]!.input,{owner:'owned',group:'Laoban Workers',other:'Laoban Managers',principal:'DEVPC\\worker1'});
    assert.match(calls[1]!.script,/separate Windows identities/);
    await assert.rejects(grantPoolRole(pool,'invalid' as 'worker','me',run),/worker or manager/);
    assert.equal(await createPoolRoleAccount(pool,'manager','mgr1',run),'.\\mgr1');
    assert.match(calls[2]!.script,/Read-Host.*-AsSecureString/);
    assert.doesNotMatch(JSON.stringify(calls[2]!.input),/password/i);
});

test('managed trust publishes only manager-readable existing pool keys, never the control private key',async t=>{
    const m=await fixture(t);
    await mkdir(m.management);
    const keys={control:join(m.root,'control-private.pem'),controlPublic:m.managementPublicKey,
        evidence:m.evidencePrivateKey,evidencePublic:join(m.root,'evidence-public.pem')};
    await generateManagementKeys(keys.control,keys.controlPublic);await generateManagementKeys(keys.evidence,keys.evidencePublic);
    const p={root:m.root,keys,management:{directory:m.management}} as Pool;
    await publishManagedPool(p,async()=>{});await publishManagedPool(p,async()=>{});
    assert.deepEqual(await readFile(join(m.management,'trust','control-public.pem')),await readFile(keys.controlPublic));
    assert.deepEqual(await readFile(join(m.management,'trust','evidence-private.pem')),await readFile(keys.evidence));
    await assert.rejects(readFile(join(m.management,'trust','control-private.pem')),/ENOENT/);
    await writeFile(join(m.management,'trust','control-public.pem'),'changed');
    await assert.rejects(publishManagedPool(p,async()=>{}),/differs/);
});

test('managed access proves the actual role, supports Windows-protected credential repair and rejects worker management access',async t=>{
    const m=await fixture(t),calls:unknown[]=[];
    const run=async(_op:string,script:string,input:unknown)=>{
        assert.match(script,/ProtectedData\]::Unprotect/);assert.match(script,/-Persistent \$false/);
        calls.push(input);return '';
    };
    let allowed=false;
    const probe=async()=>{if(!allowed)throw Error('denied');};
    await assert.rejects(connectMachineShares(m,false,run,probe),/NetworkService.*denied/);
    assert.equal((await readAccessStatus(m,false))?.ok,false);
    assert.equal(calls.length,0);
    await writeFile(windowsAccessFile(m.root,false),'encrypted');
    await connectMachineShares(m,false,async(op,script,input)=>{await run(op,script,input);allowed=true;return '';},probe);
    assert.deepEqual(calls,[{file:windowsAccessFile(m.root,false),shares:[m.communication]}]);
    assert.equal((await readAccessStatus(m,false))?.ok,true);
    await mkdir(join(m.management,'trust'),{recursive:true});
    await assert.rejects(connectMachineShares(m,false,run,probe),/Worker can read the management share/);
    await writeFile(join(m.management,'trust','control-public.pem'),'control');
    await writeFile(join(m.management,'trust','evidence-private.pem'),'evidence');
    await connectMachineShares(m,true,run,probe);
    assert.equal(await readFile(m.managementPublicKey,'utf8'),'control');
    assert.equal(await readFile(m.evidencePrivateKey,'utf8'),'evidence');
    assert.equal((await readAccessStatus(m,true))?.ok,true);
    await writeFile(join(m.management,'trust','control-public.pem'),'changed');
    await assert.rejects(connectMachineShares(m,true,run,probe),/Management trust differs/);
});

test('service setup invokes the managed path and quotes even flag-like values without changing script policy',async()=>{
    const calls:string[][]=[];
    await setupWorker({directory:'\\\\DEVPC\\worker-communication',name:'worker1',managedPool:true},()=>{},()=>{},async args=>{calls.push([...args]);});
    assert.ok(calls[0]!.includes('-ManagedPool'));assert.ok(calls[0]!.includes('-Interactive'));
    const args=workerSetupPowerShellArgs(['-NoProfile','-File',"C:/O'Brien/install.ps1",'-Name','-ManagedPool','-ManagedPool']);
    const command=Buffer.from(args.at(-1)!,'base64').toString('utf16le');
    assert.match(command,/O''Brien/);assert.match(command,/-Name '-ManagedPool' -ManagedPool/);
    assert.doesNotMatch(command,/ExecutionPolicy/);
    const script=await readFile(await poolBootstrapPath(),'utf8');
    assert.match(script,/Disable-ScheduledTask/);assert.doesNotMatch(script,/Stop-ScheduledTask/);
    assert.match(script,/ensure-machine/);assert.match(script,/Set-LaobanServiceAccess/);
});

test('managed service readiness requires a fresh manager heartbeat and matching worker launch, not merely service status',async t=>{
    const m=await fixture(t),run=join(m.root,'worker-run');
    const access={serviceManager:()=>({status:async()=>value('running')})} as unknown as ManagerAccess;
    await writeFile(join(m.root,'state.json'),JSON.stringify({version:'2.4.5',desiredRunning:true}));
    await writeFile(join(run,'launch.json'),JSON.stringify({id:'launch',version:'2.4.5'}));
    await writeFile(join(run,'ready.json'),JSON.stringify({id:'launch'}));
    await writeFile(join(m.root,'manager-run.json'),JSON.stringify({id:'current'}));
    await writeFile(join(m.root,'manager-ready.json'),JSON.stringify({id:'previous',timestamp:0}));
    let now=0;
    await assert.rejects(verifyMachine(m,access,()=>now,async()=>{now+=180_000;}),/not confirmed/);
    now=0;
    await verifyMachine(m,access,()=>now,async()=>{
        now+=1000;await writeFile(join(m.root,'manager-ready.json'),JSON.stringify({id:'current',timestamp:now}));
    });
    assert.equal(now,1000);
    await writeFile(join(m.root,'manager-access.json'),JSON.stringify({ok:false,message:'Manager access denied'}));
    await assert.rejects(verifyMachine(m,access,()=>now,async()=>{throw Error('must fail immediately');}),/Manager access denied/);
    assert.equal(newerRelease('2.5.0','2.4.9999'),true);
    assert.equal(newerRelease('2.4.4','2.4.5'),false);
    assert.equal(newerRelease('2.4.5','2.4.5-rc.1'),true);
});

test('Windows credential provisioning uses DPAPI instead of plaintext and permits repeating the OS repair',{skip:process.platform!=='win32'},async t=>{
    const m=await fixture(t),installer=await poolServiceAccessPath(),quote=(s:string)=>"'"+s.replace(/'/g,"''")+"'";
    const source=String.raw`
$ErrorActionPreference='Stop'
try {
 . ([ScriptBlock]::Create([IO.File]::ReadAllText(`+quote(installer)+String.raw`)))
 function Get-Credential { param($Message); [pscredential]::new('DEVPC\restricted',(ConvertTo-SecureString 'test-password' -AsPlainText -Force)) }
 $root=`+quote(m.root)+String.raw`
 Set-LaobanServiceAccess $root 'DEVPC' 'worker'
 Set-LaobanServiceAccess $root 'DEVPC' 'worker'
 $file=Join-Path $root 'worker-network.dpapi'
 $encrypted=[IO.File]::ReadAllBytes($file)
 if ([Text.Encoding]::UTF8.GetString($encrypted).Contains('test-password')) { throw 'Plaintext' }
 $plain=[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[Security.Cryptography.DataProtectionScope]::LocalMachine)) | ConvertFrom-Json
 if ($plain.user -ne 'DEVPC\restricted' -or $plain.password -ne 'test-password') { throw 'Incorrect Windows credential' }
 Write-Output 'DPAPI-COMPLETE'
 exit 0
} catch { Write-Output $_.Exception.Message; exit 1 }
`;
    const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],{encoding:'utf8',timeout:30000});
    assert.equal(result.status,0,result.stdout+result.stderr);assert.match(result.stdout,/DPAPI-COMPLETE/);
});
