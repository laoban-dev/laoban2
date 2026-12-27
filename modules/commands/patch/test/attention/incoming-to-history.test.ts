import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {state,threads,statusRow} from '../../test-support/attention-support';

test('attention lists incoming thread and ready patch; completed delivery leaves only the historical record',async t=>{
    const f=await deliveryFixture(runCli,t);
    const zip=await f.make('ready.zip');
    let s=await state(f);
    assert.equal(s.check,'unverified');assert.deepEqual(s.items.map(i=>[i.filename,i.thread,i.state]),[['ready.zip','review','ready']]);
    assert.equal((await threads(f))[0]!.state,'incoming');
    const table=await f.ok('status');
    assert.match(table,/^PATCH FILE\s+#\s+TASK\s+COMMIT MESSAGE\s+STATUS\s+NEXT ACTION$/m);
    assert.match(statusRow(table,'ready.zip'),/^ready\.zip\s+—\s+Review\s+fix: verified change\s+ready\s+patch receive$/);
    assert.match(await f.ok('thread','review'),/No integrated deliveries yet/);
    await f.ok('receive','--file',zip);
    s=await state(f);assert.equal(s.check,'passed');assert.deepEqual(s.items,[]);
    assert.equal((await threads(f))[0]!.summary,'no outstanding deliveries');
    assert.equal(JSON.parse(await f.ok('status','--all','--json')).rows.length,1);
    assert.equal(f.git('status','--porcelain'),'');
});
