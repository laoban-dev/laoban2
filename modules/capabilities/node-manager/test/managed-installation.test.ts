import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {value} from '@laoban/errors';
import {publishManagedPool,generateManagementKeys,
    setupWorker,poolBootstrapPath,workerSetupPowerShellArgs,connectMachineShares,
    probeWorkerDirectory,readAccessStatus,verifyMachine,newerRelease} from '../src';
import type {Machine,ManagerAccess,Pool} from '../src';

async function fixture(t:{after:(fn:()=>Promise<void>)=>void}){
    const root=await mkdtemp(join(tmpdir(),'managed-install-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const management=join(root,'management'),communication=join(root,'communication');
    await mkdir(join(root,'worker-run'));await mkdir(join(root,'manager-private'));
    const m={root,name:'worker1',poolAccess:'windows',workerAccount:'NetworkService',communication,management,
        managementPublicKey:join(root,'control-public.pem'),evidencePrivateKey:join(root,'manager-private','evidence.pem')} as Machine;
    return m;
}

test('managed trust publishes only manager-readable existing pool keys, never the control private key',async t=>{
    const m=await fixture(t);
    await mkdir(m.management);
    const keys={control:join(m.root,'control-private.pem'),controlPublic:m.managementPublicKey,
        evidence:m.evidencePrivateKey,evidencePublic:join(m.root,'evidence-public.pem')};
    await generateManagementKeys(keys.control,keys.controlPublic);await generateManagementKeys(keys.evidence,keys.evidencePublic);
    const p={root:m.root,keys,management:{directory:m.management}} as Pool;
    await publishManagedPool(p);await publishManagedPool(p);
    assert.deepEqual(await readFile(join(m.management,'trust','control-public.pem')),await readFile(keys.controlPublic));
    assert.deepEqual(await readFile(join(m.management,'trust','evidence-private.pem')),await readFile(keys.evidence));
    await assert.rejects(readFile(join(m.management,'trust','control-private.pem')),/ENOENT/);
    await writeFile(join(m.management,'trust','control-public.pem'),'changed');
    await assert.rejects(publishManagedPool(p),/differs/);
});

test('filesystem probes use current service identity, ignore old credentials and report denied paths',async t=>{
    const m=await fixture(t);
    await writeFile(join(m.root,'worker-network.json'),'not valid JSON');
    await writeFile(join(m.root,'worker-network.dpapi'),'not valid DPAPI');
    await assert.rejects(connectMachineShares(m,false),/worker service.*create probe.*communication/);
    const denied=await readAccessStatus(m,false);
    assert.equal(denied?.ok,false);assert.ok(denied?.identity);
    assert.match(denied!.message,/Services > Log On/);
    await mkdir(m.communication);
    await connectMachineShares(m,false);
    assert.equal((await readAccessStatus(m,false))?.ok,true);
    await mkdir(join(m.management,'trust'),{recursive:true});
    await assert.rejects(connectMachineShares(m,false),/Worker can read the management share/);
    await assert.rejects(connectMachineShares(m,true),/managers/);
    await mkdir(join(m.management,'managers'));
    await assert.rejects(connectMachineShares(m,true),/control-public.pem/);
    await writeFile(join(m.management,'trust','control-public.pem'),'control');
    await writeFile(join(m.management,'trust','evidence-private.pem'),'evidence');
    await connectMachineShares(m,true);
    assert.equal(await readFile(m.managementPublicKey,'utf8'),'control');
    assert.equal(await readFile(m.evidencePrivateKey,'utf8'),'evidence');
    assert.equal((await readAccessStatus(m,true))?.ok,true);
    await writeFile(join(m.management,'trust','control-public.pem'),'changed');
    await assert.rejects(connectMachineShares(m,true),/Management trust differs/);
    await probeWorkerDirectory(m.communication);
    assert.deepEqual(await import('node:fs/promises').then(fs=>fs.readdir(m.communication)),[]);
    assert.equal(await readFile(join(m.root,'worker-network.json'),'utf8'),'not valid JSON');
});

test('service setup invokes the managed path and quotes even flag-like values without changing script policy',async()=>{
    const calls:string[][]=[];
    await setupWorker({directory:'\\\\DEVPC\\worker-communication',name:'worker1',managedPool:true},()=>{},()=>{},async args=>{calls.push([...args]);});
    assert.ok(calls[0]!.includes('-ManagedPool'));assert.ok(calls[0]!.includes('-NonInteractive'));
    const args=workerSetupPowerShellArgs(['-NoProfile','-File',"C:/O'Brien/install.ps1",'-Name','-ManagedPool','-ManagedPool']);
    const command=Buffer.from(args.at(-1)!,'base64').toString('utf16le');
    assert.match(command,/O''Brien/);assert.match(command,/-Name '-ManagedPool' -ManagedPool/);
    assert.doesNotMatch(command,/ExecutionPolicy/);
    for(const flag of ['-SmbUser','-Enrollment','-ConfigureAccess'])
        assert.throws(()=>workerSetupPowerShellArgs(['-File','installer.ps1',flag,'value']),/Invalid installer parameter/);
    const script=await readFile(await poolBootstrapPath(),'utf8');
    assert.match(script,/Disable-ScheduledTask/);assert.doesNotMatch(script,/Stop-ScheduledTask/);
    assert.match(script,/ensure-machine/);assert.doesNotMatch(script,/Set-LaobanServiceAccess|Get-Credential|Read-Host/);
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
