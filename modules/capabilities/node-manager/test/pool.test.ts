import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {PoolNetwork,PoolAccount,PoolShare} from '@laoban/manager';
import {initPool,enrolPoolWorker,poolStatus,removePool,readPool,defaultPool,poolBootstrapPath,connectMachineShares,serviceCredentialFile,poolRelease,verifyMachine,setupPoolSmb,previewPoolSmb,poolSmbStatus,removePoolSmb,poolToolInstallerPath,setupWorker,setupWorkerAccess,localManagerKeys,resolvePoolRelease,defaultWinSw} from '../src';
import type {PoolOptions,Machine,ManagerAccess} from '../src';
import {value} from '@laoban/errors';
import {windowsPoolNetwork} from '../src/pool-network';

async function fixture(t:import('node:test').TestContext){
    const temp=await mkdtemp(join(tmpdir(),'laoban pool '));t.after(()=>rm(temp,{recursive:true,force:true}));
    const shares=new Map<string,PoolShare>(),accounts=new Map<string,PoolAccount>(),disabled=new Set<string>();
    const trace:string[]=[];let firewall=false,failed=false;
    const network:PoolNetwork={
        ensureShare:async s=>{shares.set(s.name,s);},
        inspectShare:async s=>shares.has(s.name),
        removeShare:async s=>{shares.delete(s.name);},
        ensureFirewall:async()=>{firewall=true;},
        inspectFirewall:async()=>firewall,
        removeFirewall:async()=>{firewall=false;},
        ensureAccount:async a=>{trace.push(a.name);accounts.set(a.name,a);disabled.delete(a.name);if(failed){failed=false;throw Error('simulated partial provisioning');}},
        inspectAccount:async a=>accounts.has(a.name)&&!disabled.has(a.name),
        disableAccount:async a=>{disabled.add(a.name);}
    };
    const root=join(temp,'pool'),options:PoolOptions={root,host:'DEVPC',network,protect:async path=>{assert.equal(path,root);trace.push('protect');}};
    const bootstrap=join(temp,'installer.ps1');
    await writeFile(bootstrap,'trusted script');
    const setup={laobanVersion:'2.3.1',managerVersion:'2.3.1',winSwSha256:'a'.repeat(64),bootstrap};
    return {temp,root,options,setup,shares,accounts,disabled,trace,fail:()=>{failed=true;}};
}
test('initializes once, protects before keys, preserves identity and reports two shares',async t=>{
    const f=await fixture(t);
    assert.deepEqual(await poolStatus(f.options),{initialized:false});
    const first=await initPool(f.options),key=await readFile(first.keys.control);
    assert.equal(first.communication.unc,'\\\\DEVPC\\worker-communication');
    assert.deepEqual(f.trace,['protect']);
    const second=await initPool(f.options);assert.deepEqual(first,second);
    assert.deepEqual(await readFile(second.keys.control),key);
    assert.deepEqual(await poolStatus(f.options),{initialized:true,active:true,host:'DEVPC',communication:true,management:true,firewall:true,keys:true,workers:[]});
});
test('refuses foreign pool directory and renamed pool host',async t=>{
    const f=await fixture(t);
    await mkdir(f.root);await writeFile(join(f.root,'foreign'),'keep');
    await assert.rejects(initPool(f.options),/existing nonempty/);
    assert.equal(await readFile(join(f.root,'foreign'),'utf8'),'keep');
    await rm(join(f.root,'foreign'));
    await initPool(f.options);
    await assert.rejects(initPool({...f.options,host:'OTHERPC'}),/different host/);
});
test('reconstructs a missing public key without rotating signing identity',async t=>{
    const f=await fixture(t),p=await initPool(f.options);
    const expected=await readFile(p.keys.controlPublic);
    await rm(p.keys.controlPublic);await initPool(f.options);
    assert.deepEqual(await readFile(p.keys.controlPublic),expected);
    await rm(p.keys.control);await assert.rejects(initPool(f.options),/private key is missing/);
});
test('enrolment retries same credentials after partial provisioning, never exports control-private',async t=>{
    const f=await fixture(t),p=await initPool(f.options);
    f.fail();await assert.rejects(enrolPoolWorker(f.options,'worker1',f.setup),/partial provisioning/);
    const dir=await enrolPoolWorker(f.options,'worker1',f.setup);
    const saved=await readFile(join(dir,'enrolment.json'),'utf8');
    const data=JSON.parse(saved);
    assert.equal(f.trace[1],f.trace[2]);
    assert.notEqual(data.workerCredential.password,data.managerCredential.password);
    assert.deepEqual(f.accounts.get(data.workerCredential.name)?.shares,[p.communication]);
    assert.deepEqual(f.accounts.get(data.managerCredential.name)?.shares,[p.communication,p.management]);
    assert.deepEqual((await readdir(dir)).sort(),['control-public.pem','enrolment.json','evidence-private.pem','install-laoban-worker.ps1','install-laoban.ps1']);
    assert.deepEqual(await readFile(join(dir,'evidence-private.pem')),await readFile(p.keys.evidence));
    await enrolPoolWorker(f.options,'worker1',f.setup);
    assert.equal(await readFile(join(dir,'enrolment.json'),'utf8'),saved);
    assert.doesNotMatch(JSON.stringify(await poolStatus(f.options)),/password|private.pem/);
    await assert.rejects(enrolPoolWorker(f.options,'worker1',{...f.setup,laobanVersion:'2.4.0'}),/different release/);
    await assert.rejects(enrolPoolWorker(f.options,'../bad',f.setup),/valid worker name/);
    await assert.rejects(enrolPoolWorker(f.options,'worker2',{...f.setup,managerVersion:'latest'}),/exact versions/);
});
test('removal is retryable, preserves keys and job evidence, disables accounts',async t=>{
    const f=await fixture(t),p=await initPool(f.options),dir=await enrolPoolWorker(f.options,'worker1',f.setup);
    await writeFile(join(p.communication.directory,'job'),'evidence');
    await removePool(f.options);await removePool(f.options);
    assert.equal(f.shares.size,0);assert.equal(f.disabled.size,2);
    assert.equal(await readFile(join(p.communication.directory,'job'),'utf8'),'evidence');
    assert.ok(await readPool(f.root));assert.ok(await readFile(join(dir,'enrolment.json')));
    assert.match(JSON.stringify(await poolStatus(f.options)),/"active":false/);
    await assert.rejects(enrolPoolWorker(f.options,'worker2',f.setup),/Initialize/);
    await initPool(f.options);await enrolPoolWorker(f.options,'worker1',f.setup);
    assert.equal(f.disabled.size,0);
});
test('Windows network adapter passes input separately, scopes firewall and checks owned share before removal',async()=>{
    const calls:{op:string;script:string;input:unknown}[]=[];
    const network=windowsPoolNetwork(async(op,script,input)=>{calls.push({op,script,input});return 'true';});
    const share={name:'worker-communication',directory:'C:\\pool\\communication',unc:'\\\\dev\\worker-communication'};
    await network.ensureShare(share,'owner');await network.ensureFirewall('owner');
    const account={name:'lbworker',password:'secret!$()',owner:'owner',shares:[share]};
    await network.ensureAccount(account);assert.equal(await network.inspectAccount(account),true);
    await network.removeShare(share,'owner');
    assert.match(calls[0]!.script,/-EncryptData \$true -CachingMode None/);
    assert.match(calls[1]!.script,/-RemoteAddress LocalSubnet -Profile Private/);
    assert.doesNotMatch(calls[2]!.script,/secret/);
    assert.deepEqual(calls[2]!.input,account);
    assert.match(calls[4]!.script,/Foreign share[\s\S]*Remove-SmbShare/);
});
test('service networking authenticates inside role with separate account and checks actual access',async t=>{
    const f=await fixture(t);
    const m={root:f.temp,communication:'\\\\DEVPC\\worker-communication',management:'\\\\DEVPC\\worker-management'} as Machine;
    await mkdir(join(f.temp,'manager-private'));
    await writeFile(serviceCredentialFile(f.temp,false),JSON.stringify({user:'worker',password:'one'}));
    await writeFile(serviceCredentialFile(f.temp,true),JSON.stringify({user:'manager',password:'two'}));
    const calls:unknown[]=[],accessible=new Set<string>();
    const run=async(_op:string,script:string,input:unknown)=>{
        assert.match(script,/-Persistent \$false/);assert.doesNotMatch(script,/one|two|GlobalMapping/);
        calls.push(input);accessible.add((input as {share:string}).share);return '';
    };
    const probe=async(path:string)=>{if(!accessible.has(path))throw Error('denied');};
    await connectMachineShares(m,false,run,probe);
    assert.deepEqual(calls,[{share:m.communication,user:'worker',password:'one'}]);
    accessible.clear();calls.length=0;
    await connectMachineShares(m,true,run,probe);
    assert.deepEqual(calls,[{share:m.communication,user:'manager',password:'two'},{share:m.management,user:'manager',password:'two'}]);
    accessible.clear();calls.length=0;
    await connectMachineShares({...m,management:join(f.temp,'manager-private','management')},true,run,probe);
    assert.deepEqual(calls,[{share:m.communication,user:'manager',password:'two'}]);
    accessible.clear();await assert.rejects(connectMachineShares(m,false,async()=>'',probe),/denied/);
    await rm(serviceCredentialFile(f.temp,false));await connectMachineShares(m,false,async()=>{throw Error('must not map');},probe);
});
test('source bootstrap contains enrolment and verifies service registration',async()=>{
    const script=await readFile(await poolBootstrapPath(),'utf8');
    assert.match(script,/ParameterSetName="Enrolment"/);
    assert.match(script,/worker-network.json/);assert.match(script,/Join-Path \$privateDir 'network.json'/);
    assert.match(script,/verify-machine/);
});

test('pool pins release choices once and rejects inconsistent defaults',async t=>{
    const f=await fixture(t);
    await assert.rejects(initPool(f.options,{...f.setup,managerVersion:'latest'}),/exact/);
    await initPool(f.options,f.setup);
    assert.deepEqual(await poolRelease(f.root),{laobanVersion:'2.3.1',managerVersion:'2.3.1',winSwSha256:'a'.repeat(64)});
    await initPool(f.options,f.setup);
    await assert.rejects(initPool(f.options,{...f.setup,managerVersion:'2.4.0'}),/Conflicting/);
});
test('bootstrap requires matching readiness rather than service state alone',async t=>{
    const f=await fixture(t),root=f.temp,m={root,name:'worker1'} as Machine;
    const access={serviceManager:()=>({status:async()=>value('running')})} as unknown as ManagerAccess;
    const run=join(root,'worker-run');await mkdir(run);
    await writeFile(join(root,'state.json'),JSON.stringify({version:'2.3.1',desiredRunning:true}));
    await writeFile(join(run,'launch.json'),JSON.stringify({id:'new',version:'2.3.1'}));
    await writeFile(join(run,'ready.json'),JSON.stringify({id:'old'}));
    let now=0;
    await assert.rejects(verifyMachine(m,access,()=>now,async()=>{now+=180_000;}),/registration was not confirmed/);
    now=0;
    await verifyMachine(m,access,()=>now,async()=>{
        now+=1000;await writeFile(join(run,'ready.json'),JSON.stringify({id:'new'}));
    });
    assert.equal(now,1000);
});


test('SMB setup is independent of pool trust and service enrolment',async t=>{
    const f=await fixture(t);
    assert.deepEqual(await poolSmbStatus(f.options),{initialized:false});
    const p=await setupPoolSmb(f.options);
    assert.deepEqual(await poolSmbStatus(f.options),{initialized:true,host:'DEVPC',active:true,communication:true,management:true,firewall:true});
    assert.deepEqual((await readdir(f.root)).sort(),['communication','management','pool.json']);
    assert.equal(f.accounts.size,0);
    assert.match(JSON.stringify(await poolStatus(f.options)),/"active":false/);
    await assert.rejects(enrolPoolWorker(f.options,'worker1',f.setup),/Initialize/);
    const full=await initPool(f.options);
    assert.deepEqual(p,full);assert.equal(f.trace.filter(x=>x==='protect').length,1);
    await enrolPoolWorker(f.options,'worker1',f.setup);
    const key=await readFile(full.keys.control);
    await removePoolSmb(f.options);await removePoolSmb(f.options);
    assert.equal(f.disabled.size,0);assert.equal(f.shares.size,0);
    assert.deepEqual(await readFile(full.keys.control),key);
    assert.match(JSON.stringify(await poolStatus(f.options)),/"active":false/);
    await assert.rejects(enrolPoolWorker(f.options,'worker2',f.setup),/Initialize/);
    await setupPoolSmb(f.options);
    await enrolPoolWorker(f.options,'worker1',f.setup);
    assert.deepEqual(await readFile(full.keys.control),key);
    assert.equal(f.accounts.size,2);
});
test('SMB recreation does not reactivate a removed pool',async t=>{
    const f=await fixture(t);
    await initPool(f.options);
    await removePool(f.options);
    await setupPoolSmb(f.options);
    assert.match(JSON.stringify(await poolStatus(f.options)),/"active":false/);
    await assert.rejects(enrolPoolWorker(f.options,'worker1',f.setup),/Initialize/);
});
test('worker setup uses trusted shipped script, checks toolchain only, and forwards exit errors',async t=>{
    const f=await fixture(t);
    const enrolment=join(f.temp,'enrol with spaces & signs.json');
    await writeFile(enrolment,'{"secret":"not an argument"}');
    const calls:string[][]=[];
    const output:string[]=[],errors:string[]=[];
    const script=await poolBootstrapPath(),winSwPath=join(f.temp,'trusted WinSW.exe');
    const run=async(args:readonly string[],out:(s:string)=>void,err:(s:string)=>void)=>{
        calls.push([...args]);out('setup started');err('diagnostic');
    };
    await setupWorker({enrolment,winSwPath},s=>output.push(s),s=>errors.push(s),run);
    assert.deepEqual(calls,[['-NoProfile','-NonInteractive','-File',script,'-RequirePrerequisites','-WinSwPath',winSwPath,'-Enrollment',enrolment]]);
    assert.deepEqual(output,['Checking Windows administrator privileges\n','Windows administrator privileges: yes\n','setup started']);assert.deepEqual(errors,['diagnostic']);
    await assert.rejects(setupWorker({enrolment},()=>{},()=>{},async()=>{throw Error('installer failed');}),/installer failed/);
    await assert.rejects(setupWorker({enrolment:f.temp},()=>{},()=>{},run),/ordinary enrolment/);
});
test('ordinary installation script has no SMB or worker service operations; compatibility bootstrap shares its helpers',async()=>{
    const ordinary=await readFile(await poolToolInstallerPath(),'utf8');
    const worker=await readFile(await poolBootstrapPath(),'utf8');
    assert.match(ordinary,/Install-Pinned 'laoban'/);
    assert.match(ordinary,/Install-Pinned 'pnpm'/);
    assert.match(ordinary,/Install-LaobanPrerequisites/);
    assert.match(ordinary,/InvocationName -ne '\.'/);
    assert.doesNotMatch(ordinary,/New-SmbShare|WinSW|install-machine|start-machine|verify-machine|worker-network/);
    assert.match(worker,/install-laoban\.ps1/);
    assert.match(worker,/if \(\$RequirePrerequisites\) \{ Get-LaobanPrerequisites \}/);
    assert.doesNotMatch(worker,/winget\.exe|function Install-Pinned|Install-Pinned 'laoban'/);
    assert.match(worker,/install-machine/);
    assert.match(worker,/verify-machine/);
});

test('failed SMB provisioning stays disabled until a successful retry',async t=>{
    const f=await fixture(t);
    const network:PoolNetwork={...f.options.network,ensureFirewall:async()=>{throw Error('firewall blocked');}};
    await assert.rejects(setupPoolSmb({...f.options,network}),/firewall blocked/);
    assert.match(JSON.stringify(await poolSmbStatus(f.options)),/"active":false/);
    assert.equal(f.accounts.size,0);
    await setupPoolSmb(f.options);
    assert.match(JSON.stringify(await poolSmbStatus(f.options)),/"active":true/);
    assert.match(JSON.stringify(await poolStatus(f.options)),/"active":false/);
    await initPool(f.options);
    assert.match(JSON.stringify(await poolStatus(f.options)),/"active":true/);
});

test('SMB setup checks elevation before any mutation and preview works unelevated',async t=>{
    const f=await fixture(t),messages:string[]=[];
    const options={...f.options,administrator:async()=>false,report:(s:string)=>messages.push(s)};
    await assert.rejects(setupPoolSmb(options),/Run PowerShell as Administrator.*No changes were made/);
    assert.deepEqual(await poolSmbStatus(f.options),{initialized:false});
    assert.deepEqual(await readdir(f.temp),['installer.ps1']);
    assert.deepEqual(messages,['Checking Windows administrator privileges','Windows administrator privileges: no']);
    messages.length=0;
    await previewPoolSmb(options);
    assert.match(messages.join('\n'),/no changes will be made/);
    assert.match(messages.join('\n'),/administrator privileges: no/);
    assert.ok(messages.some(s=>s.includes('Protect pool directory '+f.root)));
    assert.ok(messages.some(s=>s.includes('worker-communication')&&s.includes(join(f.root,'communication'))));
    assert.ok(messages.some(s=>s.includes('worker-management')&&s.includes(join(f.root,'management'))));
    assert.ok(messages.some(s=>s.includes('TCP 445, Private profile, LocalSubnet only')));
    assert.deepEqual(await readdir(f.temp),['installer.ps1']);
    assert.deepEqual(f.trace,[]);assert.equal(f.shares.size,0);assert.equal(f.accounts.size,0);
});
test('SMB setup reports the failing step and retries an empty directory after failed ACL protection',async t=>{
    const f=await fixture(t),messages:string[]=[];
    const options={...f.options,administrator:async()=>true,report:(s:string)=>messages.push(s)};
    await assert.rejects(setupPoolSmb({...options,protect:async()=>{throw Error('Set-Acl: Access denied');}}),/Set-Acl: Access denied/);
    assert.match(messages.at(-1)??'',/Protect pool directory/);
    assert.deepEqual(await readdir(f.root),[]);
    assert.deepEqual(await poolSmbStatus(f.options),{initialized:false});
    messages.length=0;
    await previewPoolSmb(options);
    assert.deepEqual(await readdir(f.root),[]);
    assert.deepEqual(f.trace,[]);
    messages.length=0;
    await setupPoolSmb(options);
    assert.match(messages.join('\n'),/administrator privileges: yes[\s\S]*Protect pool directory[\s\S]*worker-communication[\s\S]*worker-management[\s\S]*TCP 445/);
    const identity=await readFile(join(f.root,'pool.json'),'utf8');
    messages.length=0;
    await previewPoolSmb(options);
    assert.ok(messages.includes('Reuse existing pool identity and directory permissions'));
    assert.ok(!messages.some(s=>s.startsWith('Protect pool directory')));
    assert.equal(await readFile(join(f.root,'pool.json'),'utf8'),identity);
    assert.deepEqual(f.trace,['protect']);
    assert.equal(f.shares.size,2);
});
test('SMB preview and setup refuse to adopt a nonempty foreign directory',async t=>{
    const f=await fixture(t);
    await mkdir(f.root);await writeFile(join(f.root,'foreign'),'untouched');
    await assert.rejects(previewPoolSmb(f.options),/existing nonempty directory/);
    await assert.rejects(setupPoolSmb(f.options),/existing nonempty directory/);
    assert.deepEqual(await readdir(f.root),['foreign']);
    assert.deepEqual(f.trace,[]);assert.equal(f.shares.size,0);
});

test('unelevated pool administration never changes identity, enrolments, keys, SMB or accounts',async t=>{
    const f=await fixture(t),messages:string[]=[];
    const denied:PoolOptions={...f.options,administrator:async()=>false,report:s=>messages.push(s)};
    const expected=/requires administrator privileges.*Run PowerShell as Administrator.*No changes were made/;
    await assert.rejects(initPool(denied,f.setup),expected);
    assert.deepEqual(await readdir(f.temp),['installer.ps1']);
    assert.deepEqual(f.trace,[]);
    await initPool(f.options,f.setup);
    await enrolPoolWorker(f.options,'worker1',f.setup);
    const before=await poolStatus(f.options),entries=(await readdir(f.root,{recursive:true})).sort();
    const trace=[...f.trace],accounts=[...f.accounts],shares=[...f.shares];
    const credentials=await readFile(join(f.root,'enrol','worker1','enrolment.json'));
    for(const operation of [()=>enrolPoolWorker(denied,'worker2',f.setup),()=>removePool(denied),()=>removePoolSmb(denied)]){
        messages.length=0;
        await assert.rejects(operation(),expected);
        assert.deepEqual(messages,['Checking Windows administrator privileges','Windows administrator privileges: no']);
        assert.deepEqual((await readdir(f.root,{recursive:true})).sort(),entries);
        assert.deepEqual(await poolStatus(denied),before);
        assert.equal(messages.length,2);
        assert.deepEqual(await readFile(join(f.root,'enrol','worker1','enrolment.json')),credentials);
        assert.deepEqual(f.trace,trace);assert.deepEqual([...f.accounts],accounts);assert.deepEqual([...f.shares],shares);
        assert.equal(f.disabled.size,0);
    }
});
test('both installers check elevation using the common helper before their first changes',async()=>{
    const ordinary=await readFile(await poolToolInstallerPath(),'utf8'),worker=await readFile(await poolBootstrapPath(),'utf8');
    assert.match(ordinary,/function Assert-LaobanAdministrator/);
    assert.match(ordinary,/IsInRole.*Administrator/);
    assert.match(ordinary,/requires administrator privileges.*Run PowerShell as Administrator.*No changes were made/);
    assert.match(ordinary,/\$ErrorActionPreference = 'Stop'\n    Assert-LaobanAdministrator\n    Install-LaobanCli/);
    assert.match(worker,/\$ErrorActionPreference = 'Stop'\n\. \(\[ScriptBlock\]::Create\(\[IO.File\]::ReadAllText\(\(Join-Path \$InstallerDirectory 'install-laoban.ps1'\)\)\)\)\nAssert-LaobanAdministrator/);
    assert.ok(worker.indexOf('Assert-LaobanAdministrator')<worker.indexOf('New-Item -ItemType Directory'));
});

test('passive discovery ignores missing identity but never adopts foreign data or hides malformed identity',async t=>{
    const f=await fixture(t);
    assert.equal(await defaultPool(f.root),undefined);
    await mkdir(f.root);
    assert.equal(await defaultPool(f.root),undefined);
    await writeFile(join(f.root,'foreign'),'untouched');
    assert.equal(await defaultPool(f.root),undefined);
    await assert.rejects(setupPoolSmb(f.options),/existing nonempty directory/);
    assert.equal(await readFile(join(f.root,'foreign'),'utf8'),'untouched');
    await rm(join(f.root,'foreign'));
    await writeFile(join(f.root,'pool.json'),'invalid json');
    await assert.rejects(defaultPool(f.root),SyntaxError);
    await rm(join(f.root,'pool.json'));
    const smb=await setupPoolSmb(f.options);
    assert.deepEqual(await defaultPool(f.root),smb);
    await initPool(f.options);
    assert.deepEqual(await defaultPool(f.root),smb);
    await removePoolSmb(f.options);
    assert.equal(await defaultPool(f.root),undefined);
});

test('argument-free release selection pins the pool and propagates to each protected enrolment',async t=>{
    const f=await fixture(t),release=await resolvePoolRelease({},undefined,async()=>'2.4.0-alpha.2');
    await initPool(f.options,release);
    const selected=await resolvePoolRelease({},await poolRelease(f.root),async()=>{throw Error('unexpected lookup');});
    for(const name of ['worker1','worker2']){
        const dir=await enrolPoolWorker(f.options,name,{...selected,bootstrap:f.setup.bootstrap});
        const file=join(dir,'enrolment.json'),first=await readFile(file,'utf8'),e=JSON.parse(first);
        assert.equal(e.laobanVersion,'2.4.0-alpha.2');assert.equal(e.managerVersion,e.laobanVersion);
        assert.equal(e.winSwVersion,defaultWinSw.winSwVersion);assert.equal(e.winSwSha256,defaultWinSw.winSwSha256);
        await enrolPoolWorker(f.options,name,{...selected,bootstrap:f.setup.bootstrap});
        assert.equal(await readFile(file,'utf8'),first);
    }
    assert.equal(f.accounts.size,4);
});
test('direct setup requires only a UNC share, ignores enrolment files and preserves cwd',async t=>{
    const f=await fixture(t),cwd=process.cwd(),calls:string[][]=[];
    const run=async(args:readonly string[])=>{calls.push([...args]);};
    await writeFile(join(f.temp,'enrolment.json'),'{}');
    await assert.rejects(setupWorker({},()=>{},()=>{},run,f.temp),/--directory/);
    const directory='\\\\DEVPC\\worker-communication';
    await setupWorker({directory,name:'worker1'},()=>{},()=>{},run,f.temp);
    assert.deepEqual(calls,[['-NoProfile','-NonInteractive','-File',await poolBootstrapPath(),'-RequirePrerequisites','-Name','worker1','-CommunicationDirectory',directory]]);
    await setupWorker({directory,name:'worker2',smbUser:'DEVPC\\fleet'},()=>{},()=>{},run,f.temp);
    assert.ok(!calls[1]!.includes('-NonInteractive'));
    assert.deepEqual(calls[1]!.slice(-2),['-SmbUser','DEVPC\\fleet']);
    await assert.rejects(setupWorker({directory},()=>{},()=>{},run,f.temp,async()=>false),/No changes were made/);
    await assert.rejects(setupWorker({directory:'Z:\\'},()=>{},()=>{},run,f.temp),/UNC share/);
    assert.equal(calls.length,2);
    assert.equal(process.cwd(),cwd);
});
test('workgroup account is provisioned once and never gains management access',async t=>{
    const f=await fixture(t);
    await assert.rejects(setupWorkerAccess(f.options),/smb setup/);
    await setupPoolSmb(f.options);
    await assert.rejects(setupWorkerAccess({...f.options,administrator:async()=>false}),/No changes were made/);
    assert.equal(f.accounts.size,0);
    f.fail();await assert.rejects(setupWorkerAccess(f.options),/partial provisioning/);
    const saved=await readFile(join(f.root,'worker-access.json'));
    const first=await setupWorkerAccess(f.options),bytes=await readFile(first.file);
    assert.deepEqual(bytes,saved);
    assert.deepEqual(await setupWorkerAccess(f.options),first);
    assert.deepEqual(await readFile(first.file),bytes);
    assert.equal(f.accounts.size,1);
    assert.deepEqual([...f.accounts.values()][0]!.shares.map(s=>s.name),['worker-communication']);
    assert.equal(await defaultPool(f.root)!=null,true);
    assert.ok(!JSON.stringify(first).includes(JSON.parse(bytes.toString()).password));
});
test('shipped installers discover exact versions and verify both new and retained WinSW binaries',async()=>{
    const ordinary=await readFile(await poolToolInstallerPath(),'utf8'),worker=await readFile(await poolBootstrapPath(),'utf8');
    assert.match(ordinary,/Get-InstallerVersion \$Version \$prefix \$toolchain/);
    assert.match(ordinary,/installation\.json/);
    assert.doesNotMatch(ordinary,/enrolment\.json/);
    assert.match(ordinary,/'view','laoban','dist-tags'/);
    assert.match(worker,/\$WinSwVersion = '2\.12\.0'/);
    assert.ok(worker.includes(defaultWinSw.winSwSha256));
    assert.match(worker,/releases\/download\/v\$WinSwVersion\/WinSW-x64\.exe/);
    assert.match(worker,/Get-FileHash[^\n]+SHA256[^\n]+\$WinSwSha256/);
    assert.match(worker,/Retained WinSW binary does not match/);
});

test('direct manager control defaults stay local and legacy remote managers still require explicit keys',async t=>{
    const f=await fixture(t),privateDir=join(f.temp,'manager-private');
    const m={root:f.temp,management:join(privateDir,'management')} as Machine;
    assert.deepEqual(localManagerKeys(m),{key:join(privateDir,'control-private.pem'),evidenceKey:join(privateDir,'evidence-public.pem')});
    const remote={...m,management:join(f.root,'remote')};
    assert.throws(()=>localManagerKeys(remote),/--key and --evidence-key/);
    assert.deepEqual(localManagerKeys(remote,'control','evidence'),{key:'control',evidenceKey:'evidence'});
    const script=await readFile(await poolBootstrapPath(),'utf8');
    assert.match(script,/Read-Host "SMB password for \$SmbUser" -AsSecureString/);
    assert.match(script,/if \(\$enrolled -or \$direct\)[\s\S]*verify-machine/);
    assert.match(script,/\$direct[\s\S]*manager-private\\management/);
});
