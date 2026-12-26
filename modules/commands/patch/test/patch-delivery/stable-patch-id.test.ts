import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import type {Inbox} from '../../test-support/typed-fixture';

test('manual commit is identified by stable patch ID even with a different commit message',async t=>{
    const f=await fixture(t);const file=await f.make('legacy.zip');
    await f.put('source.txt','changed\n');f.git('add','source.txt');f.git('commit','-qm','refactor: manually integrated');const committed=f.sha();
    const status=(JSON.parse(await f.ok('inbox','--json')) as Inbox);assert.equal(status.deliveries[0]!.state,'already-applied');
    assert.deepEqual(status.deliveries[0]!.matchedCommit,{revision:committed,subject:'refactor: manually integrated',evidence:'patch-id'});
    const output=await f.ok('receive');assert.match(output,/ALREADY APPLIED  legacy\.zip\n  Commit: fix: verified change/);assert.match(output,new RegExp(committed.slice(0,12)));
    assert.equal(f.sha(),committed);assert.ok(!(await readdir(f.root)).some(x=>x.startsWith('review-')));
});
