import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {ScriptExecutor} from '@laoban/command-script';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {identity,configure,arrival} from '../../test-support/batch-receive-support';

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
