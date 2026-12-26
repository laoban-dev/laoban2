import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';

test('two different payloads claiming the same attempt are refused unless explicitly selected',async t=>{
    const f=await fixture(t),before=f.sha();await f.make('one.zip');const other=await f.make('two.zip',{},'other.txt');
    assert.match((await f.bad('receive')).stderr,/same change and attempt/);assert.equal(f.sha(),before);assert.equal(f.git('status','--porcelain'),'');
    await f.ok('receive','--file',other);assert.notEqual(f.sha(),before);
});
