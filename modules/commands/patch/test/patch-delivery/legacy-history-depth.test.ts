import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Inbox} from '../../test-support/typed-fixture';

test('legacy diagnosis is restricted to configured recent history',async t=>{
    const f=await fixture(t);await f.make('older.zip');await f.put('source.txt','manual adaptation\n');f.git('add','source.txt');f.git('commit','-qm','fix: verified change');
    await f.put('other.txt','another change\n');f.git('add','other.txt');f.git('commit','-qm','unrelated');
    const rows=(JSON.parse(await f.ok('inbox','--json')) as Inbox).deliveries;assert.equal(rows[0]!.state,'conflict');
});
