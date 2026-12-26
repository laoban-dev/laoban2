import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {utimes,readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {ChangeManifest,PatchServices} from '../src';
import type {ScriptCommandServices,ScriptExecutor} from '@laoban/command-script';

interface CliResult {status:number;stdout:string;stderr:string}
type RunCli=(root:string,args:readonly string[],overrides?:Partial<PatchServices&ScriptCommandServices>)=>Promise<CliResult>;
interface Fixture {
    root:string;incoming:string;
    git:(...args:string[])=>string;
    put:(path:string,contents:string)=>Promise<void>;
    sha:()=>string;
    make:(name:string,overrides?:Partial<ChangeManifest>,file?:string,contents?:string)=>Promise<string>;
    ok:(...args:string[])=>Promise<string>;
}
const {deliveryFixture}=require('../test-support/delivery-fixture.mjs') as {deliveryFixture:(run:RunCli,t:TestContext)=>Promise<Fixture>};
const {runCli}=require('../test-support/cli-fixture.mjs') as {runCli:RunCli};
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
/** Synchronise on actual worker admission rather than wall-clock assumptions.
 * A completed receive before the barrier is an immediate diagnostic failure,
 * and the generous watchdog bounds a genuine deadlock on a loaded host. */
async function waitForChecks(receiving:Promise<CliResult>,ready:Promise<void>,describe:()=>string,timeoutMs=120000){
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
        await Promise.race([
            ready,
            receiving.then(result=>{throw Error('Receive finished before expected checks started: '+describe()+'\n'+result.stdout+'\n'+result.stderr);}),
            new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('Timed out waiting for checks: '+describe())),timeoutMs);})
        ]);
    }finally{if(timer!==undefined)clearTimeout(timer);}
}
interface StatusRow {number?:number;filename:string;state:string;title?:string;revision?:string;session?:string;reason?:string;archive?:string}
const status=async(f:Fixture)=>JSON.parse(await f.ok('status','--json')) as {items:StatusRow[]};
const task={id:'remote-workers',title:'Remote Workers'};
const identity=(id:string)=>({thread:task,change:{id,attempt:1}});
async function configure(f:Fixture,dispatch:boolean){
    await f.put('.laoban/config.yaml',JSON.stringify({patches:{directory:f.incoming},workers:{dispatch}}));
    await f.put('third.txt','original\n');f.git('add','third.txt');f.git('commit','-qm','third file');
}
async function arrival(path:string,n:number){await utimes(path,n,n);}
test('batch commits oldest first, skips genuine conflicts, offers exact revisions concurrently and exposes live task sessions',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,true);
    await arrival(await f.make('first.zip',identity('first'),'other.txt','first\n'),1);
    await arrival(await f.make('conflict.zip',identity('conflict'),'source.txt','conflicting\n'),2);
    await arrival(await f.make('last.zip',identity('last'),'third.txt','last\n'),3);
    await f.put('source.txt','human\n');f.git('add','source.txt');f.git('commit','-qm','human edit');
    const held=deferred(),ready=deferred(),started=new Map<string,string>();
    const executor:ScriptExecutor=async(_c,_s,request,_args,options,_onSession,evidence)=>{
        assert.ok('name' in request);assert.equal(request.name,'check');assert.equal(options.worker,true);
        assert.ok(evidence?.delivery);const {revision,filename}=evidence.delivery;
        assert.match(f.git('show','-s','--format=%B',revision),/Development-Thread: remote-workers/);
        evidence.onWorkerDispatch?.();await evidence.onWorkerAssigned?.('worker-'+filename);
        started.set(filename,revision);if(started.size===2)ready.resolve();await held.promise;evidence.onWorkerRevision?.(revision);
    };
    const receiving=runCli(f.root,['patch','receive'],{scriptExecutor:executor});
    try{
        await waitForChecks(receiving,ready.promise,()=> 'expected first.zip and last.zip, started: '+[...started.keys()].join(', '));
        assert.equal(f.sha(),started.get('last.zip'));
        assert.equal(f.git('rev-parse','HEAD~1'),started.get('first.zip'));
        assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'human\n');
        const rows=(await status(f)).items;
        for(const filename of ['first.zip','last.zip']){
            const row=rows.find(r=>r.filename===filename);assert.ok(row);
            assert.equal(row.state,'check offered');assert.equal(row.title,'Remote Workers');
            assert.equal(row.revision,started.get(filename));assert.ok(row.session);assert.equal(row.reason,'Worker: worker-'+filename);
        }
        assert.equal(new Set(rows.filter(r=>r.state==='check offered').map(r=>r.session)).size,2);
        assert.ok(rows.every(r=>typeof r.number==='number'));assert.equal(new Set(rows.map(r=>r.number)).size,3);
        assert.ok(rows.some(r=>r.filename==='conflict.zip'&&r.state==='rebase required'&&r.archive));
        const rendered=await f.ok('status');assert.match(rendered,/Remote Workers/);assert.match(rendered,/check offered/);
        const history=await f.ok('status','--all','--json');assert.match(history,/"task": "Remote Workers"/);
    }finally{held.resolve();await receiving;}
    const result=await receiving;assert.notEqual(result.status,0,result.stdout);
    assert.match(result.stdout,/2 integrated, 1 rebase required/);
    assert.equal((await status(f)).items.filter(r=>r.state==='check offered').length,0);
    const count=(await readdir(f.root)).filter(n=>n.startsWith('review-')).length;
    assert.match(await f.ok('receive'),/No actionable/);
    assert.equal((await readdir(f.root)).filter(n=>n.startsWith('review-')).length,count);
});
test('without worker dispatch, local checks finish before the next integration and still commit before checking',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,false);
    await arrival(await f.make('first.zip',identity('first'),'other.txt'),1);
    await arrival(await f.make('last.zip',identity('last'),'third.txt'),2);
    const held=deferred(),ready=deferred(),started:string[]=[];
    const executor:ScriptExecutor=async(_c,_s,_r,_a,options,_onSession,evidence)=>{
        assert.equal(options.local,true);assert.ok(evidence?.delivery);
        const revision=evidence.delivery.revision;assert.equal(f.sha(),revision);
        started.push(revision);if(started.length===1){ready.resolve();await held.promise;}
        assert.equal(f.sha(),revision);
    };
    const receiving=runCli(f.root,['patch','receive'],{scriptExecutor:executor});
    try{
        await waitForChecks(receiving,ready.promise,()=> 'expected first local check, started: '+started.length);
        const rows=(await status(f)).items;
        assert.ok(rows.some(r=>r.filename==='first.zip'&&r.state==='check running'));
        assert.ok(rows.some(r=>r.filename==='last.zip'&&r.state==='ready'));
        assert.equal(f.sha(),started[0]);assert.equal(await readFile(join(f.root,'third.txt'),'utf8'),'original\n');
    }finally{held.resolve();await receiving;}
    const result=await receiving;assert.equal(result.status,0,result.stderr);assert.equal(started.length,2);
    assert.equal(f.sha(),started[1]);assert.match(result.stdout,/2 integrated, 0 rebase required/);
});

test('a failed worker check retains its commit and handover without preventing a later passing check',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,true);
    await arrival(await f.make('failure.zip',identity('fails'),'other.txt'),1);
    await arrival(await f.make('success.zip',identity('passes'),'third.txt'),2);
    const executor:ScriptExecutor=async(_c,_s,_r,_a,_options,_onSession,evidence)=>{
        assert.ok(evidence?.delivery);
        evidence.onWorkerDispatch?.();evidence.onWorkerRevision?.(evidence.delivery.revision);
        if(evidence.delivery.filename==='failure.zip')throw Error('Worker failed');
    };
    const result=await runCli(f.root,['patch','receive'],{scriptExecutor:executor});
    assert.notEqual(result.status,0,result.stdout);
    assert.match(result.stdout,/2 integrated, 0 rebase required, 1 unsuccessful/);
    assert.match(result.stdout,/AI handover ZIP:/);
    assert.match(f.git('log','-2','--format=%B'),/Change-Id: fails/);
    assert.match(f.git('log','-1','--format=%B'),/Change-Id: passes/);
    const history=JSON.parse(await f.ok('status','--all','--json')) as {rows:{filename:string;check:boolean;headMoved:boolean;revision:string}[]};
    assert.equal(history.rows.find(r=>r.filename==='failure.zip')?.check,false);
    assert.equal(history.rows.find(r=>r.filename==='success.zip')?.check,true);
    assert.ok(history.rows.every(r=>!r.headMoved));
    assert.match(await f.ok('status'),/HEAD .* — PASSED/);
    assert.equal(f.git('status','--porcelain'),'');
});

test('a corrective delivery running on a worker is received but not verified until the pinned check completes',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,true);
    await f.make('conflict.zip',identity('conflict'),'source.txt','conflict\n');
    await f.put('source.txt','human\n');f.git('add','source.txt');f.git('commit','-qm','human');
    const initial=await runCli(f.root,['patch','receive']);assert.notEqual(initial.status,0);
    const original=(await status(f)).items.find(i=>i.filename==='conflict.zip')!;assert.ok(original.number&&original.session);
    const ref={number:original.number,session:original.session,key:'remote-workers/conflict'};
    const correction=await f.make('correction.zip',{...identity('correction'),resolves:[ref]},'source.txt','fixed\n');
    const held=deferred(),ready=deferred(),started=new Map<string,string>();
    const executor:ScriptExecutor=async(_c,_s,_request,_args,_options,_onSession,evidence)=>{
        assert.ok(evidence?.delivery);const {revision,filename}=evidence.delivery;
        evidence.onWorkerDispatch?.();await evidence.onWorkerAssigned?.('worker');
        started.set(filename,revision);ready.resolve();await held.promise;evidence.onWorkerRevision?.(revision);
    };
    const receiving=runCli(f.root,['patch','receive','--file',correction],{scriptExecutor:executor});
    try{
        await waitForChecks(receiving,ready.promise,()=> 'expected correction.zip, started: '+[...started.keys()].join(', '));
        const live=JSON.parse(await f.ok('status','--json')) as {items:StatusRow[];links:{state:string}[]};
        assert.ok(live.items.some(i=>i.session===original.session));
        assert.equal(live.links[0]?.state,'received — check offered');
        assert.match(await f.ok('status'),/Wait \/ check status/);
        // Another commit can arrive while the worker checks the earlier revision.
        await f.put('third.txt','parallel\n');f.git('add','third.txt');f.git('commit','-qm','parallel work');
    }finally{held.resolve();await receiving;}
    const result=await receiving;assert.equal(result.status,0,result.stderr);
    const complete=JSON.parse(await f.ok('status','--json')) as {items:StatusRow[];links:{state:string}[]};
    assert.equal(complete.links[0]?.state,'verified');
    assert.ok(!complete.items.some(i=>i.session===original.session));
});

test('worker-start barrier reports an early receive failure and bounds a hung admission',async()=>{
    const never=deferred();
    await assert.rejects(waitForChecks(Promise.resolve({status:1,stdout:'integration failed',stderr:'diagnostic'}),never.promise,()=> 'no checks'),
        /Receive finished before expected checks started: no checks[\s\S]*integration failed[\s\S]*diagnostic/);
    const pending=new Promise<CliResult>(()=>{});
    await assert.rejects(waitForChecks(pending,never.promise,()=> 'no checks',5),/Timed out waiting for checks: no checks/);
    const ready=deferred();ready.resolve();
    await waitForChecks(pending,ready.promise,()=> 'ready');
});
