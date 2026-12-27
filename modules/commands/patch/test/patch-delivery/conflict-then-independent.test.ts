import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {utimes} from 'node:fs/promises';

test('conflicting delivery produces rebase request and later independent delivery integrates',async t=>{
    const f=await fixture(t);const older=await f.make('older.zip',{change:{id:'older',attempt:1}},'other.txt');const newer=await f.make('newer.zip');
    await utimes(older,2,2);await utimes(newer,1,1);
    await f.put('source.txt','changed elsewhere\n');f.git('add','.');f.git('commit','-qm','intervening');const sha=f.sha();
    const r=await f.bad('receive');assert.match(r.stdout,/Request rebase: review\/first/);assert.match(r.stdout,/increment attempt to 2/);assert.doesNotMatch(r.stdout,/Applicability errors|Current Git SHA|Package valid/);assert.match(r.stdout,/Receiving Review — #\d+ \(attempt 1\)\n  Patch: newer\.zip\n  Commit: fix: verified change/);
    assert.notEqual(f.sha(),sha);assert.match(f.git('log','-1','--format=%B'),/Change-Id: older/);assert.equal(f.git('status','--porcelain'),'');
});
