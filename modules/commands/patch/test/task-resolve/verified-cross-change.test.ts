import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {linkedStatus,reference} from '../../test-support/task-resolve-support';

test('verified cross-change response closes a rebase failure only after successful check',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('conflicted.zip');await f.put('source.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');const ref=reference((await linkedStatus(f)).items[0]!);
    const correction=await f.make('correction.zip',{change:{id:'new-fix',attempt:1},resolves:[ref]},'source.txt','fixed\n');
    assert.ok((await linkedStatus(f)).items.some(i=>i.session===ref.session));
    await f.ok('receive','--file',correction);const view=await linkedStatus(f);
    assert.equal(view.items.length,0);assert.equal(view.links[0]?.state,'verified');
});
