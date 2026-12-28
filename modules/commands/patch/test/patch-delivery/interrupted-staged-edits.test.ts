import {runCli,fixture} from '../../test-support/typed-fixture';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {access,rename} from 'node:fs/promises';
import {join} from 'node:path';

test('interrupted uncommitted delivery still refuses unrelated staged edits and discard',async t=>{
    const f=await fixture(t),before=f.sha();await f.make();
    // Force Git commit to fail after staging the delivery, without a platform-specific hook.
    const access=nativeDeliveryAccess(gitProjectRoot);
    const failure=await runCli(f.root,['patch','receive'],{patchAccess:{...access,commit:async()=>{throw Error('commit interrupted');}}});assert.notEqual(failure.status,0);
    await f.put('other.txt','human\n');f.git('add','other.txt');assert.match((await f.bad('receive')).stderr,/no longer matches/);assert.match((await f.bad('discard')).stderr,/no longer matches/);
    f.git('restore','--source=HEAD','--staged','--worktree','other.txt');await f.ok('discard');assert.equal(f.sha(),before);assert.equal(f.git('status','--porcelain'),'');
});

test('a pending legacy Git-directory receipt migrates and resumes the same delivery',async t=>{
    const f=await fixture(t),before=f.sha();await f.make();
    const a=nativeDeliveryAccess(gitProjectRoot);
    const failure=await runCli(f.root,['patch','receive'],{patchAccess:{...a,commit:async()=>{throw Error('commit interrupted');}}});
    assert.notEqual(failure.status,0);assert.equal(f.sha(),before);
    const state=join(f.root,'.laoban','state'),git=join(f.root,'.git');
    for(const name of ['delivery.json','patch-ids.json'])
        await rename(join(state,name),join(git,'laoban-'+name));
    await f.ok('receive');
    assert.notEqual(f.sha(),before);
    assert.equal(f.git('status','--porcelain'),'');
    for(const name of ['delivery.json','patch-ids.json'])
        await assert.rejects(access(join(git,'laoban-'+name)),{code:'ENOENT'});
    await assert.rejects(access(join(state,'delivery.json')),{code:'ENOENT'});
    await access(join(state,'patch-ids.json'));
});
