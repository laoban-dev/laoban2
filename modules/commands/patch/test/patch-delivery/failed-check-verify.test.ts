import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';

test('failed check is recorded against its retained commit and verify is a separate session',async t=>{
    const f=await fixture(t,{fail:true});await f.make('failed.zip');await f.bad('receive');
    const revision=f.sha();await f.bad('verify');
    const rows=JSON.parse(await f.ok('status','--failed','--json')).rows;
    assert.equal(rows.length,2);
    assert.equal(rows[1].filename,'failed.zip');assert.equal(rows[1].revision,revision);assert.equal(rows[1].patchCheck,true);assert.equal(rows[1].check,false);
    assert.equal(rows[0]!.filename,'failed.zip');assert.equal(rows[0]!.revision,revision);assert.equal(rows[0]!.patchCheck,null);assert.equal(rows[0]!.check,false);
    assert.match(rows[0]!.session,/-patch-verify$/);assert.match(rows[1].session,/-patch-receive$/);
    assert.equal(f.sha(),revision);
});
