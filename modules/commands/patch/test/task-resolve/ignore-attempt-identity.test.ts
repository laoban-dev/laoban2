import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {linkedStatus} from '../../test-support/task-resolve-support';

test('ignoring a failed rebase does not ignore a new attempt with the same number',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.make('old.zip');await f.put('source.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');
    const row=(await linkedStatus(f)).items[0]!;
    assert.equal((await runCli(f.root,['task','ignore',String(row.number)])).status,0);
    assert.equal((await linkedStatus(f)).actions.ignored.length,1);
    await f.make('second.zip',{change:{id:'first',attempt:2}});
    const ready=await linkedStatus(f);
    assert.equal(ready.actions.ignored.length,0);
    assert.equal(ready.actions.incoming[0]?.number,row.number);
    await f.put('source.txt','again\n');f.git('add','.');f.git('commit','-qm','again');
    await f.bad('receive');
    const failed=await linkedStatus(f);
    assert.equal(failed.actions.needsResolution[0]?.number,row.number);
    assert.equal(failed.actions.ignored.length,0);
});
