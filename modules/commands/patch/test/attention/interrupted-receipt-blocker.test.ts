import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {state,statusRow} from '../../test-support/attention-support';

test('status table distinguishes an interrupted receipt from a dirty working tree',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.make('waiting.zip');
    const incoming=await f.make('interrupted.zip',{change:{id:'second',attempt:1}},'other.txt');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    const before=f.sha();
    const interrupted=await runCli(f.root,['patch','receive','--file',incoming],{patchAccess:{...adapter,commit:async()=>{throw Error('interrupted');}}});
    assert.notEqual(interrupted.status,0);
    const reason='An interrupted delivery is pending; use patch receive to recover';
    const table=await f.ok('status');
    assert.match(statusRow(table,'interrupted.zip'),/interrupted — receive to recover/);
    assert.match(statusRow(table,'waiting.zip'),/Not received — interrupted delivery pending\s+patch receive$/);
    assert.doesNotMatch(statusRow(table,'interrupted.zip'),/Not received/);
    assert.doesNotMatch(table,/git status --short/);
    const guidance=await runCli(f.root,['task','resolve'],{copyToClipboard:async()=>assert.fail('must not request handover')});
    assert.equal(guidance.status,0,guidance.stderr);
    assert.match(guidance.stdout,/earlier receive was interrupted/);
    assert.match(guidance.stdout,/Next: laoban patch receive/);
    const json=await state(f);
    assert.equal(json.items.find(i=>i.filename==='waiting.zip')!.reason,reason);
    assert.equal(f.sha(),before);
});
