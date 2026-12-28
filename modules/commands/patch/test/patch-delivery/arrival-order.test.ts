import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {utimes} from 'node:fs/promises';

test('batch integrates outstanding deliveries in arrival order; superseded attempts are ignored',async t=>{
    const f=await fixture(t);const old=await f.make('first-patch.zip');
    const latest=await f.make('second-patch.zip',{change:{id:'first',attempt:2}});
    const independent=await f.make('independent-patch.zip',{change:{id:'independent',attempt:1}},'other.txt');
    for(const [path,n] of [[old,3],[latest,2],[independent,4]] as const)await utimes(path,n,n);
    assert.match(await f.ok('inbox','--all'),/SUPERSEDED  first-patch\.zip/);
    await f.ok('receive');assert.match(f.git('log','-1','--format=%B'),/Change-Id: independent/);
    assert.match(f.git('log','-2','--format=%B'),/Change-Attempt: 2/);assert.match(f.git('log','-1','--format=%B','HEAD~1'),/Change-Attempt: 2/);assert.match(await f.ok('receive'),/No new deliveries\./);
    assert.equal(f.git('status','--porcelain'),'');
});
