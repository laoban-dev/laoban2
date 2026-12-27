import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {ScriptExecutor} from '@laoban/command-script';
import {nativeDeliveryAccess,gitProjectRoot} from "@laoban/node-git";
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {deferred,waitForChecks,status,identity,configure,arrival} from '../../test-support/batch-receive-support';

test('without worker dispatch, all deliveries commit before one shared local check',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,false);
    await arrival(await f.make('first.zip',{...identity('first'),thread:{id:'first-task',title:'First Task'}},'other.txt'),1);
    await arrival(await f.make('last.zip',identity('last'),'third.txt','changed\n'),2);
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
        assert.ok(rows.some(r=>r.filename==='last.zip'&&r.state==='check running'));
        assert.equal(f.sha(),started[0]);assert.equal(await readFile(join(f.root,'third.txt'),'utf8'),'changed\n');
    }finally{held.resolve();await receiving;}
    const result=await receiving;assert.equal(result.status,0,result.stderr);assert.equal(started.length,1);
    assert.equal(f.sha(),started[0]);assert.match(result.stdout,/2 integrated, 0 rebase required/);
    assert.match(result.stdout,/Local batch check includes: first.zip, last.zip/);
    const history=JSON.parse(await f.ok('status','--all','--json')) as {rows:{filename:string;revision:string;check:boolean;batch:{revision:string;session:string;members:{filename:string}[]}}[]};
    assert.equal(history.rows.length,2);
    assert.ok(history.rows.every(r=>r.check&&r.batch.revision===f.sha()&&r.batch.members.length===2));
    assert.equal(new Set(history.rows.map(r=>r.revision)).size,2);
    assert.equal(f.git('rev-parse','laoban/thread/first-task'),f.git('rev-parse','HEAD~1'));
    assert.equal(f.git('rev-parse','laoban/thread/remote-workers'),f.sha());
    assert.match(await f.ok('status'),/shared with #\d+/);
    assert.deepEqual((await status(f)).items,[]);
});


test('one failed local batch check marks every integrated member, preserves conflicts and creates one shared failure handover',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,false);
    await arrival(await f.make('first.zip',identity('first'),'other.txt'),1);
    await arrival(await f.make('conflict.zip',identity('conflict'),'source.txt'),2);
    await arrival(await f.make('last.zip',identity('last'),'third.txt'),3);
    await f.put('source.txt','intervening\n');f.git('add','source.txt');f.git('commit','-qm','human edit');
    let checks=0;
    const executor:ScriptExecutor=async(_c,_s,_r,_a,options,_onSession,evidence)=>{
        checks++;assert.equal(options.local,true);assert.equal(evidence?.delivery?.revision,f.sha());throw Error('shared failure');
    };
    const result=await runCli(f.root,['patch','receive'],{scriptExecutor:executor});
    assert.notEqual(result.status,0);assert.equal(checks,1);
    assert.match(result.stdout,/2 integrated, 1 rebase required/);
    const rows=(await status(f)).items;
    const failed=rows.filter(r=>r.state==='check failed');
    assert.deepEqual(failed.map(r=>r.filename).sort(),['first.zip','last.zip']);
    assert.equal(new Set(failed.map(r=>r.archive)).size,1);assert.ok(failed[0]!.archive);
    assert.ok(rows.some(r=>r.filename==='conflict.zip'&&r.state==='rebase required'));
    assert.match(await f.ok('status'),/shared with #\d+/);
    assert.match(await f.ok('inbox'),/REBASE ALREADY REQUESTED  conflict.zip/);
    assert.match(await f.ok('receive'),/REBASE ALREADY REQUESTED  conflict.zip/);
    assert.equal(f.git('status','--porcelain'),'');
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'intervening\n');
});

test('interrupted later integration defers the check until receipt recovery',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,false);
    await arrival(await f.make('first.zip',identity('first'),'other.txt'),1);
    await arrival(await f.make('last.zip',identity('last'),'third.txt'),2);
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    let commits=0,checks=0;
    const executor:ScriptExecutor=async()=>{checks++;};
    const interrupted=await runCli(f.root,['patch','receive'],{scriptExecutor:executor,patchAccess:{...adapter,commit:async(...args)=>{
        if(++commits===2)throw Error('interrupted');return adapter.commit(...args);
    }}});
    assert.notEqual(interrupted.status,0);assert.equal(checks,0);
    assert.match(interrupted.stdout,/Local check deferred/);
    assert.match(f.git('log','-1','--format=%B'),/Change-Id: first/);
    const recovered=await runCli(f.root,['patch','receive'],{scriptExecutor:executor});
    assert.equal(recovered.status,0,recovered.stderr);assert.equal(checks,1);
    assert.match(f.git('log','-1','--format=%B'),/Change-Id: last/);
    assert.equal(f.git('status','--porcelain'),'');assert.deepEqual((await status(f)).items,[]);
});

test('a moving HEAD during a shared local check does not verify any member',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,false);
    await arrival(await f.make('first.zip',identity('first'),'other.txt'),1);
    await arrival(await f.make('last.zip',identity('last'),'third.txt'),2);
    let checks=0;
    const executor:ScriptExecutor=async()=>{
        checks++;await f.put('source.txt','external change\n');
        f.git('add','source.txt');f.git('commit','-qm','external change during check');
    };
    const r=await runCli(f.root,['patch','receive'],{scriptExecutor:executor});
    assert.equal(r.status,0,r.stderr);assert.equal(checks,1);
    assert.match(r.stdout,/not proof for a single revision/);
    const rows=(await status(f)).items.filter(r=>r.state==='check inconclusive');
    assert.deepEqual(rows.map(r=>r.filename).sort(),['first.zip','last.zip']);
});
