import {runCli,fixture} from '../../test-support/typed-fixture';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Inbox} from '../../test-support/typed-fixture';

test('a committed replacement supersedes even when verification fails, and recovery preserves the trailers',async t=>{
    const f=await fixture(t,{fail:true}),original=await f.make('old.zip');
    const replacement=await f.make('replacement.zip',{change:{id:'replacement',attempt:1},supersedes:['review/first']});
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    const before=f.sha();
    const interrupted=await runCli(f.root,['patch','receive','--file',replacement],{patchAccess:{...adapter,commit:async()=>{throw Error('interrupted');}}});
    assert.notEqual(interrupted.status,0);assert.equal(f.sha(),before);
    assert.equal((JSON.parse(await f.ok('inbox','--all','--json')) as Inbox).deliveries.find(r=>r.path===original)!.state,'blocked');
    const failed=await f.bad('receive');assert.match(failed.stdout,/check FAILED/);
    const committed=f.sha();assert.notEqual(committed,before);
    assert.match(f.git('log','-1','--format=%B'),/Supersedes: review\/first/);
    assert.equal((JSON.parse(await f.ok('inbox','--all','--json')) as Inbox).deliveries.find(r=>r.path===original)!.state,'superseded');
    await f.ok('receive','--file',original);assert.equal(f.sha(),committed);
});
