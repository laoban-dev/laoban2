import {test} from 'node:test';
import assert from 'node:assert/strict';
import {utimes} from 'node:fs/promises';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {taskStatus,other,linkedStatus} from '../../test-support/task-resolve-support';

test('bulk ignore validates all numbers before recording independent decisions',async t=>{
    const f=await deliveryFixture(runCli,t);
    const first=await f.make('first.zip'),second=await f.make('second.zip',other,'other.txt');
    await utimes(first,1,1);await utimes(second,2,2);
    await f.put('source.txt','human\n');await f.put('other.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');
    const rows=(await linkedStatus(f)).items;
    const a=rows.find(r=>r.filename==='first.zip')!.number,b=rows.find(r=>r.filename==='second.zip')!.number;
    for(const invalid of [a+',999999',a+',',a+','+a,a+',x']){
        const result=await runCli(f.root,['task','ignore',invalid]);
        assert.notEqual(result.status,0,invalid);
        assert.equal((await linkedStatus(f)).actions.ignored.length,0);
    }
    const splitInvalid=await runCli(f.root,['task','ignore',String(a),'999999']);
    assert.notEqual(splitInvalid.status,0);assert.equal((await linkedStatus(f)).actions.ignored.length,0);
    const result=await runCli(f.root,['task','ignore',a+','+b]);
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,new RegExp('Ignored #'+a));assert.match(result.stdout,new RegExp('Ignored #'+b));
    const view=await linkedStatus(f);assert.equal(view.actions.ignored.length,2);assert.equal(view.actions.needsResolution.length,0);
    const tasks=await taskStatus(f,'review|migration');assert.equal(tasks.flatMap(x=>x.resolutions).length,2);
});
