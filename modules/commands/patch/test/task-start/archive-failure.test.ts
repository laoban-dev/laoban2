import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {put,threadList} from '../../test-support/task-start-support';

test('an archive failure does not register the task',async t=>{
    const f=await deliveryFixture(runCli,t);await put(f,{prompt:'${task}'});
    const r=await runCli(f.root,['task','start','No archive'],{rebaseArchive:async()=>{throw Error('archive unavailable');}});
    assert.notEqual(r.status,0);assert.match(r.stderr,/archive unavailable/);assert.deepEqual(await threadList(f),[]);
});
