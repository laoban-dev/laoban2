import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {threads} from '../../test-support/attention-support';

test('help focuses on everyday commands while old recovery commands remain usable',async t=>{
    const f=await deliveryFixture(runCli,t);
    const result=await f.run('--help');assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/status \[options\]/);assert.match(result.stdout,/threads \[options\]/);
    assert.doesNotMatch(result.stdout,/^  (inbox|verify|commit|discard) \[options\]/m);
    assert.match(await f.ok('inbox'),/No actionable/);
    await f.ok('thread','start','planned','--title','Planned');
    assert.match(await f.ok('thread','planned'),/No integrated deliveries yet/);
    await f.ok('thread','close','planned');
    assert.deepEqual(await threads(f),[]);assert.equal(JSON.parse(await f.ok('threads','--all','--json'))[0].state,'closed');
});
