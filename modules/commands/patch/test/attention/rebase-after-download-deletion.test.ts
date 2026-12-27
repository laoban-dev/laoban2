import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {state,threads,statusRow} from '../../test-support/attention-support';

test('rebase survives deletion of download and disappears when a higher attempt is integrated',async t=>{
    const f=await deliveryFixture(runCli,t);
    const zip=await f.make('conflict.zip');
    await f.put('source.txt','intervening\n');f.git('add','.');f.git('commit','-qm','intervening');
    await f.bad('receive','--file',zip);
    let s=await state(f);assert.equal(s.items.length,1);assert.equal(s.items[0]!.state,'rebase required');
    assert.match(s.items[0]!.archive,/\.zip$/);assert.match(s.items[0]!.session,/-patch-receive$/);
    assert.ok(s.items[0]!.reason);
    assert.ok(statusRow(await f.ok('status'),'conflict.zip').endsWith('task resolve '+s.items[0]!.number));
    assert.ok((await f.ok('status','--full')).includes(s.items[0]!.reason));
    assert.match(await f.ok('inbox'),/REBASE ALREADY REQUESTED  conflict.zip/);
    assert.equal((await f.ok('receive')).trim(),'No actionable delivery packages found');
    assert.match(await f.ok('receive','--full'),/REBASE ALREADY REQUESTED  conflict.zip/);
    assert.equal((await f.ok('receive')).trim(),'No actionable delivery packages found');
    assert.equal((await state(f)).items[0]!.session,s.items[0]!.session);
    await rm(zip);
    s=await state(f);assert.equal(s.items[0]!.filename,'conflict.zip');assert.match((await threads(f))[0]!.summary,/rebase required/);
    const next=await f.make('rebased.zip',{change:{id:'first',attempt:2}});
    s=await state(f);assert.deepEqual(s.items.map(i=>i.filename),['rebased.zip']);
    const out=await f.ok('receive');assert.match(out,/Receiving Review — #\d+ \(attempt 2\)/);await rm(next);
    assert.deepEqual((await state(f)).items,[]);
});
