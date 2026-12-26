import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Inbox} from '../../test-support/typed-fixture';

test('uncommitted, conflicting or merely mentioned supersession never hides the original',async t=>{
    const f=await fixture(t),original=await f.make('original.zip');
    const replacement=await f.make('conflict.zip',{change:{id:'replacement',attempt:1},supersedes:['review/first']},'other.txt','new\n');
    await f.put('other.txt','locally changed\n');f.git('add','other.txt');
    f.git('commit','-qm','Human note','-m','Supersedes: review/first');
    await f.bad('receive','--file',replacement);
    const rows=(JSON.parse(await f.ok('inbox','--all','--json')) as Inbox).deliveries;
    assert.equal(rows.find(r=>r.path===replacement)!.state,'conflict');
    assert.equal(rows.find(r=>r.path===original)!.state,'new');
    await f.ok('receive','--file',original);
});
