import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import {join} from 'node:path';
import {type ThreadView} from '../../test-support/patch-delivery-support';

test('retry recovers exact committed delivery if the thread tag update was interrupted',async t=>{
    const f=await fixture(t);await f.make();f.git('tag','laoban/thread',f.sha());
    const failure=await f.bad('receive');assert.match(failure.stderr,/cannot lock ref|exists/);
    const committed=f.sha();assert.equal(f.git('status','--porcelain'),'');assert.doesNotMatch(failure.stdout,/Running laoban check|DELIVERY-CHECK/);
    await assert.rejects(access(join(f.root,'.log')),{code:'ENOENT'});
    const interrupted=JSON.parse(await f.ok('status','--all','--json')).rows[0];
    assert.equal(interrupted.revision,committed);assert.equal(interrupted.patchCheck,true);assert.equal(interrupted.check,null);
    f.git('tag','-d','laoban/thread');const output=await f.ok('receive');
    assert.ok(output.includes('Recovering Review — #'+interrupted.number+' (attempt 1)'));
    assert.ok(output.includes('Running laoban check — Review — #'+interrupted.number+' (attempt 1)'));
    assert.equal(f.sha(),committed);assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    const recovered=JSON.parse(await f.ok('status','--all','--json')).rows[0];
    assert.equal(recovered.number,interrupted.number);
    assert.deepEqual((JSON.parse(await f.ok('threads','--json')) as ThreadView[])[0]!.check,{revision:committed,state:'passed'});
});
