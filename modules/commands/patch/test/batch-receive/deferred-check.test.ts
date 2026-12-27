import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {identity,configure,arrival} from '../../test-support/batch-receive-support';
import type {ScriptExecutor} from '@laoban/command-script';

for(const worker of [false,true])test('deferred receive commits every delivery without '+(worker?'worker or ':'')+'local check',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,worker);
    await arrival(await f.make('one.zip',identity('one'),'other.txt'),1);
    await arrival(await f.make('two.zip',identity('two'),'source.txt'),2);
    // Exercise the worker dispatch branch with a genuine conflict between
    // independent deliveries. Local dispatch covers the clean batch.
    if(worker){
        await arrival(await f.make('conflict.zip',identity('conflict'),'third.txt'),1.5);
        await f.put('third.txt','human edit\n');f.git('add','third.txt');f.git('commit','-qm','human edit');
    }
    const start=f.sha();
    let checks=0;
    const executor:ScriptExecutor=async()=>{checks++;};
    const result=await runCli(f.root,['patch','receive','--defer-check'],{scriptExecutor:executor});
    if(worker)assert.notEqual(result.status,0,result.stdout);
    else assert.equal(result.status,0,result.stderr+result.stdout);
    assert.equal(checks,0);
    assert.equal(f.git('rev-list','--count',start+'..HEAD'),'2');
    assert.equal(f.git('status','--porcelain'),'');
    assert.match(result.stdout,/2 integrated/);
    assert.match(result.stdout,/Verification deferred/);
    const history=JSON.parse(await f.ok('status','--all','--json')) as {rows:{check:boolean|null}[]};
    assert.equal(history.rows.length,worker?3:2);assert.ok(history.rows.every(r=>r.check===null));
    if(worker){assert.match(result.stdout,/2 integrated, 1 rebase required/);assert.match(await f.ok('plan'),/Rebase required \(1\)/);}
    assert.match(await f.ok('plan'),/HEAD .* — UNVERIFIED/);
    assert.match(await f.ok('plan'),/verify current HEAD/);
    const verified=await runCli(f.root,['patch','verify'],{scriptExecutor:executor});
    assert.equal(verified.status,0,verified.stderr+verified.stdout);
    assert.equal(checks,1);
    assert.equal(f.git('rev-list','--count',start+'..HEAD'),'2');
});

test('explicitly selected delivery can be deferred, then checked without another commit',async t=>{
    const f=await deliveryFixture(runCli,t);
    const file=await f.make();
    const out=await f.ok('receive','--file',file,'--defer-check');
    assert.match(out,/Verification deferred/);assert.doesNotMatch(out,/Running laoban check/);
    const head=f.sha();
    const number=out.match(/Receiving Review — #(\d+) /)?.[1];assert.ok(number);
    const retried=await f.ok('verify');
    assert.ok(retried.includes('Running laoban check — Review — #'+number+' (attempt 1)'));
    assert.match(retried,/check PASSED/);
    assert.equal(f.sha(),head);
});
