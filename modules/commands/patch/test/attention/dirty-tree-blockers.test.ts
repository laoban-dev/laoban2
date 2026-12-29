import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {state,statusRow} from '../../test-support/attention-support';

test('status table identifies each unreceived delivery and its dirty-tree blocker without changing Git',async t=>{
    const f=await deliveryFixture(runCli,t),head=f.sha();
    await f.make('one.zip');
    await f.make('two.zip',{change:{id:'second',attempt:1}},'other.txt');
    const reason='Working tree or index is not clean';
    const assertBlocked=async(checkPresentation=false)=>{
        const before=f.git('status','--porcelain');
        if(checkPresentation){
            const output=await f.ok('status');
            assert.match(output,/^HEAD .* INCONCLUSIVE \(working tree dirty\)$/m);
            for(const name of ['one.zip','two.zip']){
                assert.match(statusRow(output,name),/\s+Not received — working tree or index dirty\s+git status --short$/);
            }
            assert.match(output,/^Not received$/m);
            assert.doesNotMatch(output,/^Needs attention$/m);
            assert.equal(output.split("git status --short").length-1,2);
            const full=await f.ok('status','--full');
            assert.match(full,/^Not received$/m);
            assert.match(statusRow(full,'one.zip'),/Not received — working tree or index dirty/);
        }
        const json=await state(f);
        assert.equal(json.dirty,true);
        assert.equal(json.items.length,2);
        assert.ok(json.items.every(i=>i.state==='blocked'&&i.reason===reason));
        const guidance=await runCli(f.root,['task','resolve'],{copyToClipboard:async()=>assert.fail('blocked resolution must be read-only')});
        assert.equal(guidance.status,0,guidance.stderr);
        assert.match(guidance.stdout,/protecting your uncommitted work/);
        assert.match(guidance.stdout,/Next: git status --short/);
        assert.match(guidance.stdout,/Then run: laoban task resolve/);
        assert.match(guidance.stdout,new RegExp(before.includes('untracked.txt')?'untracked.txt':'source.txt'));
        assert.doesNotMatch(guidance.stdout,/Next: Working tree/);
        assert.equal(f.sha(),head);
        assert.equal(f.git('status','--porcelain'),before);
    };
    await f.put('source.txt','unstaged change\n');
    await assertBlocked(true);
    f.git('add','source.txt');
    await assertBlocked();
    f.git('restore','--staged','--worktree','source.txt');
    await f.put('untracked.txt','untracked change\n');
    await assertBlocked();
    await rm(f.root+'/untracked.txt');
    const clean=await f.ok('status');
    for(const name of ['one.zip','two.zip'])assert.match(statusRow(clean,name),/\s+Not received — ready\s+patch receive$/);
    assert.doesNotMatch(clean,/Working tree or index is not clean/);
    assert.equal(f.git('status','--porcelain'),'');
});
