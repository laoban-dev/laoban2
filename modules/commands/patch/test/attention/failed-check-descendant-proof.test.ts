import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {state,threads} from '../../test-support/attention-support';

test('failed project check retains archive and is cleared by a full successful descendant check, not by partial check',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('red.zip');await f.bad('receive');
    let s=await state(f);assert.equal(s.check,'failed');assert.equal(s.items.length,1);assert.equal(s.items[0]!.filename,'red.zip');
    assert.match(s.items[0]!.archive,/\.zip$/);
    await f.put('source.txt','fixed\n');f.git('add','.');f.git('commit','-qm','fix forward');
    const partial=await runCli(f.root,['check','--module','a']);assert.equal(partial.status,0,partial.stderr);
    s=await state(f);assert.equal(s.check,'unverified');assert.equal(s.items.length,1);
    assert.equal(s.items[0]?.filename,'red.zip');
    assert.match(await f.ok('plan'),/HEAD .* — PARTIAL/);
    assert.match(await f.ok('status'),/HEAD .* — UNVERIFIED/);
    const full=await runCli(f.root,['check','--all']);assert.equal(full.status,0,full.stderr);
    s=await state(f);assert.equal(s.check,'passed');assert.deepEqual(s.items,[]);
    assert.equal((await threads(f))[0]!.summary,'no outstanding deliveries');
    assert.match(await f.ok('status','--all'),/red.zip/);
});
