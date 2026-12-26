import {deliveryFixture,runCli} from '../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('receive emits a small uploadable report in its nested check session, after committing',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true}),before=f.sha();
    await f.make('failed-check.zip');
    const failed=await f.bad('receive');
    assert.notEqual(f.sha(),before);
    assert.match(failed.stdout,/check FAILED/);
    const path=failed.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
    assert.ok(path,failed.stdout+failed.stderr);
    assert.match(path,/patch-receive[/\\]invocations[/\\]/);
    const report=await readFile(path,'utf8');
    assert.match(report,/Patch: failed-check.zip/);assert.ok(report.includes(f.sha()));
    assert.match(report,/Thread: review \/ first \(attempt 1\)/);
    assert.match(report,/DELIVERY-CHECK/);assert.match(failed.stdout,/Output tail \(unstructured\):[\s\S]*DELIVERY-CHECK/);
    const view=JSON.parse(await f.ok('status','--json'));
    assert.equal(view.items[0].failureReport,path);
    assert.equal(f.git('status','--porcelain'),'');
});
