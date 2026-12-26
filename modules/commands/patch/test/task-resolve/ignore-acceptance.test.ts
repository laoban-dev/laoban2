import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {resolve,linkedStatus} from '../../test-support/task-resolve-support';

test('ignore records acceptance, not verification, and survives another invocation',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('red.zip');await f.bad('receive');
    const row=(await linkedStatus(f)).items[0]!,head=f.sha();
    assert.equal((await resolve(f,String(row.number),async()=>{})).status,0);
    assert.equal((await linkedStatus(f)).actions.resolutionRequested[0]?.number,row.number);
    const ignored=await runCli(f.root,['task','ignore',String(row.number)],{copyToClipboard:async()=>{assert.fail('ignore must not call clipboard');}});
    assert.equal(ignored.status,0,ignored.stderr);
    assert.match(ignored.stdout,/Ignored #/);
    const view=await linkedStatus(f);
    assert.equal(view.actions.needsResolution.length+view.actions.resolutionRequested.length,0);
    assert.equal(view.actions.ignored[0]?.number,row.number);
    assert.equal(view.actions.ignored[0]?.status,'check failed');
    assert.equal(f.sha(),head);
    assert.match(await f.ok('status'),/HEAD .* — FAILED/);
    assert.match(await f.ok('status'),/1 ignored/);
    assert.doesNotMatch(await f.ok('status'),/red\.zip/);
    assert.match(await f.ok('status','--full'),/Ignored[\s\S]*red\.zip/);
    const history=await runCli(f.root,['task','status','review']);
    assert.match(history.stdout,/ignored/);
    assert.match(history.stdout,/-task-ignore/);
    assert.notEqual((await resolve(f,undefined,async()=>{})).status,0);
    assert.notEqual((await runCli(f.root,['task','ignore',String(row.number)])).status,0);
});
