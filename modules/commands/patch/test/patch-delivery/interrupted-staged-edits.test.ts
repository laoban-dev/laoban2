import {runCli,fixture} from '../../test-support/typed-fixture';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {access,readFile} from 'node:fs/promises';
import {join} from 'node:path';

test('interrupted uncommitted delivery still refuses unrelated staged edits and discard',async t=>{
    const f=await fixture(t),before=f.sha();await f.make();
    // Force Git commit to fail after staging the delivery, without a platform-specific hook.
    const access=nativeDeliveryAccess(gitProjectRoot);
    const failure=await runCli(f.root,['patch','receive'],{patchAccess:{...access,commit:async()=>{throw Error('commit interrupted');}}});assert.notEqual(failure.status,0);
    await f.put('other.txt','human\n');f.git('add','other.txt');assert.match((await f.bad('receive')).stderr,/no longer matches/);assert.match((await f.bad('discard')).stderr,/no longer matches/);
    f.git('restore','--source=HEAD','--staged','--worktree','other.txt');await f.ok('discard');assert.equal(f.sha(),before);assert.equal(f.git('status','--porcelain'),'');
});

test('a pending worktree receipt resumes the same delivery without reading or changing legacy Git files',async t=>{
    const f=await fixture(t),before=f.sha();await f.make();
    const a=nativeDeliveryAccess(gitProjectRoot);
    const failure=await runCli(f.root,['patch','receive'],{patchAccess:{...a,commit:async()=>{throw Error('commit interrupted');}}});
    assert.notEqual(failure.status,0);assert.match(failure.stderr,/commit interrupted/);
    assert.equal(f.sha(),before);assert.match(f.git('status','--porcelain'),/^M  source.txt$/);
    const state=join(f.root,'.laoban','state'),git=join(f.root,'.git');
    await access(join(state,'delivery.json'));
    const pending=JSON.parse(await readFile(join(state,'delivery.json'),'utf8')) as {patchNumber:number};
    assert.ok(pending.patchNumber>0);
    const counter=await readFile(join(state,'patch-ids.json'),'utf8');
    // The obsolete Git files must not participate in recovery.
    for(const name of ['delivery.json','patch-ids.json']){
        await assert.rejects(access(join(git,'laoban-'+name)),{code:'ENOENT'});
        await f.put('.git/laoban-'+name,'invalid legacy state');
    }
    const output=await f.ok('receive');
    assert.match(output,/Recovering interrupted delivery/);assert.match(output,/check PASSED/);
    const committed=f.sha();
    assert.ok(f.git('log','-1','--format=%B').includes('Patch-Number: '+pending.patchNumber+'\nDelivery-Zip: one-patch.zip'));
    assert.equal(f.git('rev-parse','HEAD^'),before);
    assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'changed\n');
    assert.equal(f.git('status','--porcelain'),'');
    for(const name of ['delivery.json','patch-ids.json'])
        assert.equal(await readFile(join(git,'laoban-'+name),'utf8'),'invalid legacy state');
    await assert.rejects(access(join(state,'delivery.json')),{code:'ENOENT'});
    assert.equal(await readFile(join(state,'patch-ids.json'),'utf8'),counter);
});
