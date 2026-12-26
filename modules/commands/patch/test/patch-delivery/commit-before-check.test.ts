import {fixture,assertCommittedCheck} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {type ThreadView} from '../../test-support/patch-delivery-support';
import type {Inbox} from '../../test-support/typed-fixture';

test('receive commits before verification, advances thread, finds older integrated change',async t=>{
    const f=await fixture(t),before=f.sha();
    await f.make();f.git('config','tag.gpgSign','true');
    assert.match(await f.ok('inbox'),/NEW  one-patch\.zip/);assert.equal(f.git('status','--porcelain'),'');
    const output=await f.ok('receive'),committed=f.sha();
    assert.match(output,/check PASSED/);assert.match(output,/Receiving one-patch\.zip\nCommit: fix: verified change/);assert.doesNotMatch(output,/Package valid|Project:|Previous base:/);
    await assertCommittedCheck(f,output,committed);
    assert.match(output,/check PASSED\.\nPatch: one-patch\.zip\nCommit: fix: verified change\n$/);
    assert.notEqual(committed,before);assert.equal(f.git('cat-file','-t','laoban/thread/review'),'commit');assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.match(f.git('log','-1','--format=%B'),/Development-Thread: review\nChange-Id: first\nChange-Attempt: 1/);
    assert.equal(f.git('status','--porcelain'),'');
    const threads=(JSON.parse(await f.ok('threads','--json')) as ThreadView[]);assert.deepEqual(threads[0]!.check,{revision:committed,state:'passed'});
    await f.make('two-patch.zip',{thread:{id:'migration',title:'Migration'},change:{id:'second',attempt:1}},'other.txt','next\n');
    await f.ok('receive');assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.equal(f.git('rev-parse','laoban/thread/migration'),f.sha());
    assert.match(await f.ok('thread','review'),/other.txt/);
    assert.equal((JSON.parse(await f.ok('inbox','--json')) as Inbox).pending,null);
    assert.match(await f.ok('inbox','--all'),/COMMITTED  one-patch\.zip/);
    assert.match(await f.ok('receive'),/No actionable/);
});
