import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {TaskPatch} from '../../src/task-activity';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {type Item,other} from '../../test-support/task-resolve-support';

test('last only limits recent outcomes; all outstanding actions retain their normal projection',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.make('one.zip');await f.ok('receive');
    await f.make('two.zip',other,'other.txt');await f.ok('receive');
    await f.make('conflict.zip',{change:{id:'conflict',attempt:1}},'source.txt','delivered\n');
    await f.put('source.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');
    const normal=JSON.parse(await f.ok('status','--json')) as {items:Item[];recent:TaskPatch[]};
    const limited=JSON.parse(await f.ok('status','--last','1','--json')) as typeof normal;
    assert.deepEqual(limited.items,normal.items);
    assert.equal(normal.recent.length,2);assert.equal(limited.recent.length,1);
    assert.equal(limited.recent[0]?.filename,'two.zip');
    const text=await f.ok('status','--last','1');assert.match(text,/Needs resolution/);assert.match(text,/Recently verified/);
    const raw=JSON.parse(await f.ok('status','--all','--last','1','--json')) as {rows:Item[]};
    assert.equal(raw.rows.length,1);assert.equal(raw.rows[0]?.filename,'conflict.zip');
    for(const value of ['0','-1','1.5','no'])assert.notEqual((await f.bad('status','--last',value)).status,0);
});
