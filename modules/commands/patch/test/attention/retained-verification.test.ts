import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {state} from '../../test-support/attention-support';

test('retained thread verification remains visible after session cleanup and is not a second history store',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('red.zip');await f.bad('receive');
    await rm(f.root+'/.laoban/sessions',{recursive:true,force:true});
    const s=await state(f);assert.equal(s.check,'failed');assert.equal(s.items[0]!.state,'check failed');
    assert.equal(s.items[0]!.filename,'red.zip');assert.equal(s.items[0]!.session,undefined);
});
