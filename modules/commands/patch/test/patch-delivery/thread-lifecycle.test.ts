import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {type ThreadView} from '../../test-support/patch-delivery-support';

test('thread registry starts, closes, refuses and reopens threads independently of Git branches',async t=>{
    const f=await fixture(t),before=f.sha();
    await f.ok('thread','start','review','--title','Review thread');
    assert.deepEqual((JSON.parse(await f.ok('threads','--json')) as ThreadView[]),[{id:'review',title:'Review thread',state:'active',attention:[],summary:'no deliveries yet'}]);
    await f.ok('thread','close','review');const file=await f.make();
    assert.match(await f.ok('inbox'),/CLOSED-THREAD/);await f.bad('receive','--file',file);assert.equal(f.sha(),before);
    await f.ok('thread','reopen','review');assert.match(await f.ok('receive','--full'),/Known active thread/);
    const thread=(JSON.parse(await f.ok('threads','--json')) as ThreadView[])[0]!;assert.equal(thread.title,'Review thread');assert.equal(thread.revision,f.sha());
    await f.ok('thread','close','review');assert.equal(f.git('rev-parse','laoban/thread/review'),f.sha());
});
