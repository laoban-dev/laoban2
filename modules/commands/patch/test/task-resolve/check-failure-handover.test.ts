import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rm,readdir} from 'node:fs/promises';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {status,taskStatus,resolve,linkedStatus} from '../../test-support/task-resolve-support';

test('check failure handover copies compact report, retains commit and does not create another archive',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});await f.make('red.zip');await f.bad('receive');
    const row=(await status(f)).items[0]!,revision=f.sha(),before=(await readdir(f.root)).filter(n=>n.endsWith('.zip')).length;
    let clipboard='';const r=await resolve(f,String(row.number),async text=>{clipboard=text;});
    assert.equal(r.status,0,r.stderr);assert.match(clipboard,/fix forward with a new change ID/);assert.match(clipboard,/Failure report:/);
    assert.doesNotMatch(r.stdout,/Resolution: Rebase/);
    assert.match(clipboard,new RegExp(revision));assert.equal((await readdir(f.root)).filter(n=>n.endsWith('.zip')).length,before);
    assert.equal(f.sha(),revision);assert.equal((await status(f)).items[0]?.resolution?.copied,true);
    assert.ok(row.archive);await rm(row.archive);
    const renewed=await resolve(f,String(row.number),async()=>{});
    assert.equal(renewed.status,0,renewed.stderr);assert.match(renewed.stdout,/Current source ZIP \(if needed\):/);
    assert.equal((await readdir(f.root)).filter(n=>n.endsWith('.zip')).length,before);
    await f.put('source.txt','fixed\n');f.git('add','.');f.git('commit','-qm','fixed');
    const verified=await runCli(f.root,['check','--all']);assert.equal(verified.status,0,verified.stderr);
    assert.equal((await status(f)).items.length,0);assert.equal((await taskStatus(f,'review'))[0]?.resolutions.length,2);
    const recovered=(await linkedStatus(f)).recovered[0]!;
    assert.equal(recovered.kind,'green');assert.equal(recovered.patch.number,row.number);assert.equal(recovered.proof.revision,f.sha());
    assert.equal(recovered.proof.number,undefined);assert.match(await f.ok('status'),/check failed → green at /);
});
