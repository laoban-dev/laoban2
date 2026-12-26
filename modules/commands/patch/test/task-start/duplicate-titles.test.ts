import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {archives,run,put,threadList} from '../../test-support/task-start-support';

test('duplicate titles do not create another archive; explicit ID allows separate tasks',async t=>{
    const f=await deliveryFixture(runCli,t);await put(f,{prompt:'${task}'});
    let r=await run(f,'My task');assert.equal(r.status,0,r.stderr);
    r=await run(f,'My task');assert.notEqual(r.status,0);assert.match(r.stderr,/already exists/);assert.equal((await archives(f)).length,1);
    r=await run(f,'My task','--id','other-task');assert.equal(r.status,0,r.stderr);
    assert.deepEqual((await threadList(f)).map(x=>x.id),['my-task','other-task']);assert.equal((await archives(f)).length,2);
});
