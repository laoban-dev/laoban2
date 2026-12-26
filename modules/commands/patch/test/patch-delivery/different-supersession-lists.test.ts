import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';

test('different supersedes lists on otherwise identical packages require explicit selection',async t=>{
    const f=await fixture(t),before=f.sha();
    const one=await f.make('one.zip',{supersedes:['review/older']});
    await f.make('two.zip',{supersedes:['review/other']});
    assert.match((await f.bad('receive')).stderr,/same change and attempt/);
    assert.equal(f.sha(),before);
    await f.ok('receive','--file',one);
    assert.match(f.git('log','-1','--format=%B'),/Supersedes: review\/older/);
    assert.doesNotMatch(f.git('log','-1','--format=%B'),/Supersedes: review\/other/);
});
