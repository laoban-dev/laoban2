import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {administerHostAccess,hostAccessPowerShellArgs,setupPoolSmb,installationScript,setupWorker,workerSetupPowerShellArgs} from '../src';
import type {PoolOptions,HostAccessRunner} from '../src';

async function fixture(t:import('node:test').TestContext){
    const temp=await mkdtemp(join(tmpdir(),'host-access-'));
    t.after(()=>rm(temp,{recursive:true,force:true}));
    const root=join(temp,'pool'),trace:string[]=[];
    const options:PoolOptions={root,host:'DEVPC',administrator:async()=>true,protect:async()=>{trace.push('protect');},network:{
        ensureShare:async s=>{trace.push(s.name);},inspectShare:async()=>true,removeShare:async()=>{},
        ensureFirewall:async()=>{trace.push('firewall');},inspectFirewall:async()=>true,removeFirewall:async()=>{}
    }};
    const run:HostAccessRunner=async(path,action,name)=>{
        assert.equal(path,root);
        assert.ok((await stat(join(root,'management','managers'))).isDirectory());
        assert.ok((await stat(join(root,'management','trust','evidence-private.pem'))).isFile());
        trace.push(action+(name?' '+name:''));
    };
    return {root,trace,options,run};
}

test('access add creates a host pool before granting roles and retains trust on retries',async t=>{
    const f=await fixture(t);
    await administerHostAccess('add','worker01',f.options,f.run);
    assert.deepEqual(f.trace,['protect','worker-communication','worker-management','firewall','setup','add worker01']);
    const key=await readFile(join(f.root,'control-private.pem'));
    f.trace.length=0;
    await administerHostAccess('add','worker02',f.options,f.run);
    assert.deepEqual(f.trace,['worker-communication','worker-management','firewall','setup','add worker02']);
    assert.deepEqual(await readFile(join(f.root,'control-private.pem')),key);
    f.trace.length=0;
    await administerHostAccess('status',undefined,f.options,f.run);
    await administerHostAccess('remove','worker01',f.options,f.run);
    assert.deepEqual(f.trace,['status','remove worker01']);
});
test('access setup repairs an existing SMB-only host without replacing ownership',async t=>{
    const f=await fixture(t);
    await setupPoolSmb(f.options);
    const before=await readFile(join(f.root,'pool.json'));
    await assert.rejects(stat(join(f.root,'management','managers')),/ENOENT/);
    f.trace.length=0;
    await administerHostAccess('setup',undefined,f.options,f.run);
    assert.deepEqual(f.trace,['worker-communication','worker-management','firewall','setup']);
    assert.deepEqual(await readFile(join(f.root,'pool.json')),before);
});
test('no Windows or filesystem changes without elevation or a valid access name',async t=>{
    const f=await fixture(t);
    await assert.rejects(administerHostAccess('setup',undefined,{...f.options,administrator:async()=>false},f.run),/administrator privileges/);
    await assert.rejects(administerHostAccess('add',"a'; rm",f.options,f.run),/access name/);
    await assert.rejects(stat(f.root),/ENOENT/);
    assert.deepEqual(f.trace,[]);
});
test('a partial host role failure cannot proceed to authorise accounts',async t=>{
    const f=await fixture(t),calls:string[]=[];
    await assert.rejects(administerHostAccess('add','worker1',f.options,async(_root,action)=>{calls.push(action);throw Error('ACL failure');}),/ACL failure/);
    assert.deepEqual(calls,['setup']);
});
test('host administrator and interactive worker use quoted scripts with no passwords in their arguments',async()=>{
    const args=hostAccessPowerShellArgs("C:/O'Brien/access.ps1","C:/pool",'add','worker01');
    const command=Buffer.from(args.at(-1)!,'base64').toString('utf16le');
    assert.match(command,/O''Brien/);assert.match(command,/Add-HostAccess 'worker01'/);
    assert.ok(!args.includes('-NonInteractive'));
    assert.throws(()=>hostAccessPowerShellArgs('a','b','add','x;evil'),/access name/);
    const calls:string[][]=[];
    await setupWorker({directory:'\\\\DEVPC\\worker-communication',name:'pc',managedPool:true,interactiveAccess:true,accessName:'worker01'},()=>{},()=>{},async a=>{calls.push([...a]);});
    const native=workerSetupPowerShellArgs(calls[0]!);
    assert.ok(!native.includes('-NonInteractive'));
    assert.match(Buffer.from(native.at(-1)!,'base64').toString('utf16le'),/-ManagedPool -InteractiveAccess -AccessName 'worker01'/);
    await assert.rejects(setupWorker({directory:'\\\\DEVPC\\worker-communication',accessName:'worker01'},()=>{},()=>{},async()=>{}),/interactive/);
});
test('installer configures separate Windows identities before readiness, not via secrets in service XML',async()=>{
    const setup=await readFile(await installationScript('install-laoban-worker.ps1'),'utf8');
    assert.ok(setup.indexOf('Set-WorkerAccess $Root')<setup.indexOf('Start-AndVerifyMachine\nif'));
    const script=await readFile(await installationScript('access.ps1'),'utf8');
    assert.match(script,/Ensure-ShareRole worker-communication \$w/);
    assert.match(script,/Ensure-ShareRole worker-communication \$m/);
    assert.doesNotMatch(script,/Ensure-ShareRole worker-management \$w/);
    assert.match(script,/management\\managers.*\(OI\)\(CI\)M/);
    assert.match(script,/Read-Host.*-AsSecureString/);
    assert.match(script,/LsaAddAccountRights/);
    assert.match(script,/Invoke-CimMethod.*-MethodName Change/);
    assert.match(script,/ZeroFreeBSTR/);
    assert.doesNotMatch(script,/ConvertFrom-SecureString|cmdkey|New-SmbMapping|sc\.exe|Everyone/);
});
