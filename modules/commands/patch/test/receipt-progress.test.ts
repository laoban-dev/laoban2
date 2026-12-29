import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryFixture,runCli} from '../test-support/typed-fixture';
import {identity,configure,arrival} from '../test-support/batch-receive-support';

test('full receive retains subjects, revisions, retries and the shared check member list',async t=>{
    const f=await deliveryFixture(runCli,t);
    await configure(f,false);
    await arrival(await f.make('retry.zip',{...identity('retry'),change:{id:'retry',attempt:2}},'other.txt'),1);
    await arrival(await f.make('last.zip',identity('last'),'third.txt'),2);
    const result=await runCli(f.root,['patch','receive','--full'],{scriptExecutor:async()=>{}});
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/Receiving Remote Workers — #\d+ \(attempt 2\)\n  Patch: retry\.zip\n  Commit: /);
    assert.match(result.stdout,/Committed [a-f0-9]{40}/);
    assert.match(result.stdout,/Local batch check includes 2 deliveries:/);
    assert.match(result.stdout,/Running laoban check — Shared local check \(2 deliveries\)/);
    assert.match(result.stdout,/2 integrated and verified/);
});
