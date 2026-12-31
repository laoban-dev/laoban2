import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {WorkerView} from '@laoban/worker';
import {communicationPath,setupLoginWorker,probeWorkerDirectory} from '../src';
import type {LoginWorkerEnvironment} from '../src';
import {loginTaskArguments,windowsLoginWorker} from '../src/login-task';
import type {LoginWorkerLaunch} from '../src/login-task';

const directory='\\\\DEVPC\\worker-communication';
const view=(timestamp:number,id='worker-1',name='PC1',execution=true):WorkerView=>({
    registration:{id,name},heartbeat:{timestamp,status:'idle',...(execution?{execution:true as const}:{})}
});
async function fixture(t:import('node:test').TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban login worker '));
    t.after(()=>rm(root,{recursive:true,force:true}));
    let now=100_000,views:WorkerView[]=[],prompts=0,probes=0,autoHeartbeat=true;
    const calls:{launch:LoginWorkerLaunch;allowStart:boolean}[]=[],messages:string[]=[];
    const env:LoginWorkerEnvironment={config:join(root,'login-worker.json'),name:'PC1',executable:'C:\\Program Files\\node.exe',
        args:['C:\\Tools\\laoban.js'],cwd:'C:\\Tools',prompt:async()=>{prompts++;return 'DEVPC';},
        probe:async dir=>{assert.equal(dir,directory);probes++;},
        task:async(launch,allowStart)=>{calls.push({launch,allowStart});return allowStart?'started':'running';},
        clock:{now:()=>now,sleep:async ms=>{now+=ms;if(autoHeartbeat)views=[view(now)];}}};
    const run=(requested?:string,defaultDirectory=async()=>undefined as string|undefined,overrides:Partial<LoginWorkerEnvironment>={})=>
        setupLoginWorker(requested,defaultDirectory,async dir=>{assert.equal(dir,directory);return {workers:async()=>views};},
            s=>messages.push(s),{...env,...overrides});
    return {root,env,run,calls,messages,counts:()=>({prompts,probes}),setViews:(v:WorkerView[])=>{views=v;},
        noHeartbeat:()=>{autoHeartbeat=false;},now:()=>now};
}
test('a computer name or full directory is enough; invalid relative paths fail',()=>{
    assert.equal(communicationPath(' DEVPC '),directory);
    assert.equal(communicationPath(directory),directory);
    assert.equal(communicationPath('C:\\pool'),'C:\\pool');
    assert.throws(()=>communicationPath('relative/folder'),/computer name or an absolute/);
    assert.throws(()=>communicationPath(''),/computer name or an absolute/);
});
test('argument-free setup prompts once, reuses ordinary worker entry and waits for heartbeats',async t=>{
    const f=await fixture(t);
    await f.run();
    assert.deepEqual(JSON.parse(await readFile(f.env.config,'utf8')),{workers:{directory}});
    assert.deepEqual(f.calls,[{launch:{executable:f.env.executable,args:[...f.env.args,'admin','worker','start','--name','PC1','--config',f.env.config],
        cwd:f.env.cwd,log:join(f.root,'login-worker.log')},allowStart:true}]);
    assert.match(f.messages.join(''),/registered \(ID: worker-1\)/);
    await f.run();
    assert.deepEqual(f.counts(),{prompts:1,probes:2});
    assert.equal(f.calls[1]!.allowStart,false);
    assert.deepEqual(f.calls[0]!.launch,f.calls[1]!.launch);
    assert.deepEqual(await readdir(f.root),['login-worker.json']);
});
test('explicit or locally discovered share needs no prompt and never reads enrolment',async t=>{
    const f=await fixture(t);
    await f.run(undefined,async()=>directory);
    await f.run('DEVPC',async()=>{throw Error('should not discover');});
    assert.equal(f.counts().prompts,0);
    await assert.rejects(f.run('OTHERPC'),/different communication directory/);
    assert.equal(f.calls.length,2);
});
test('unavailable share reports Windows access and creates no configuration or task',async t=>{
    const f=await fixture(t);
    await assert.rejects(f.run('DEVPC',undefined,{probe:async()=>{throw Error('Access denied');}}),/File Explorer.*Access denied/);
    assert.deepEqual(await readdir(f.root),[]);
    assert.equal(f.calls.length,0);
});
test('an existing or stale heartbeat alone is not proof of worker startup',async t=>{
    const f=await fixture(t);f.noHeartbeat();
    f.setViews([view(f.now()),view(f.now(),'worker-2','other'),view(f.now(),'worker-3','PC1',false)]);
    await assert.rejects(f.run('DEVPC'),/No fresh execution heartbeat.*startup log/);
    assert.equal(f.calls[0]!.allowStart,false);
    assert.doesNotMatch(f.messages.join(''),/registered \(ID:/);
});
test('failure to configure task is not reported as successful and setup can retry',async t=>{
    const f=await fixture(t);
    await assert.rejects(f.run('DEVPC',undefined,{task:async()=>{throw Error('Task Scheduler unavailable');}}),/Task Scheduler unavailable/);
    assert.doesNotMatch(f.messages.join(''),/registered \(ID:/);
    await f.run();
    assert.equal(f.counts().prompts,0);
});
test('share probe uses real read, write, rename and cleanup',async t=>{
    const f=await fixture(t);
    await probeWorkerDirectory(f.root);
    assert.deepEqual(await readdir(f.root),[]);
});
test('Windows adapter registers the existing interactive token, no elevation or passwords, and preserves arguments',async()=>{
    const launch:LoginWorkerLaunch={executable:"C:\\Program Files\\node.exe",args:["C:\\O'Brien & Co\\laoban.js","$literal"],cwd:"C:\\O'Brien & Co",log:"C:\\log file.txt"};
    const calls:{script:string;input:unknown;diagnostics:unknown}[]=[];
    const task=windowsLoginWorker(async(_operation,script,input,diagnostics)=>{calls.push({script,input,diagnostics});return 'started';});
    assert.equal(await task(launch,true),'started');
    const {script,input,diagnostics}=calls[0]!;
    assert.match(script,/New-ScheduledTaskPrincipal.*-LogonType Interactive -RunLevel Limited/);
    assert.match(script,/New-ScheduledTaskTrigger -AtLogOn/);
    assert.match(script,/-MultipleInstances IgnoreNew -ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/);
    assert.match(script,/if \(\$existing -and \$existing.State -eq 'Running'\)/);
    assert.match(script,/if \(-not \$p.allowStart\)/);
    assert.doesNotMatch(script,/Password|Credential|New-LocalUser|New-SmbMapping|Highest/);
    assert.deepEqual(input,{arguments:loginTaskArguments(launch),cwd:launch.cwd,allowStart:true});
    assert.equal(diagnostics,'safe');
    const encoded=loginTaskArguments(launch).split(' ').at(-1)!;
    const command=Buffer.from(encoded,'base64').toString('utf16le');
    assert.ok(command.includes("& 'C:\\Program Files\\node.exe' 'C:\\O''Brien & Co\\laoban.js' '$literal' *> 'C:\\log file.txt'"));
    assert.match(command,/exit \$LASTEXITCODE/);
    await assert.rejects(windowsLoginWorker(async()=>'unknown')(launch,true),/Unexpected Windows task status/);
});
