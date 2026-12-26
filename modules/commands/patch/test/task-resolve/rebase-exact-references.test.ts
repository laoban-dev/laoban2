import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {resolve,linkedStatus,reference} from '../../test-support/task-resolve-support';

test('a rebased attempt can resolve its own earlier failed session; unknown or incorrect references cannot close another failure',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.make('conflicted.zip');await f.put('source.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');const original=(await linkedStatus(f)).items[0]!,ref=reference(original);
    const r=await resolve(f,String(ref.number),async()=>{});assert.equal(r.status,0,r.stderr);
    const wrong=await f.make('wrong-ref.zip',{change:{id:'wrong',attempt:1},resolves:[{...ref,number:ref.number+1}]},'other.txt');
    await f.ok('receive','--file',wrong);
    let view=await linkedStatus(f);
    assert.ok(view.items.some(i=>i.session===ref.session));
    assert.equal(view.links[0]?.state,'unmatched reference');
    assert.equal(view.actions.resolutionRequested[0]?.number,ref.number);
    const rebased=await f.make('rebased.zip',{change:{id:'first',attempt:2},resolves:[ref]});
    view=await linkedStatus(f);
    assert.ok(view.links.some(l=>l.state==='received — new'));
    assert.equal(view.actions.resolutionReceived[0]?.number,ref.number);
    await f.ok('receive','--file',rebased);view=await linkedStatus(f);
    assert.equal(view.items.length,0);
    const verified=view.links.find(l=>l.state==='verified');
    assert.equal(verified?.response.number,ref.number);
    assert.equal(verified?.target.session,ref.session);
});
