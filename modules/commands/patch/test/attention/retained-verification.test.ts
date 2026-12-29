import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rm,readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {state} from '../../test-support/attention-support';

test('deleted session evidence leaves verification unknown despite old thread and check records',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('red.zip');await f.bad('receive');
    assert.equal((await state(f)).check,'failed');
    const revision=f.sha(),local=join(f.root,'.laoban','state'),registry=join(local,'threads.json');
    const old=JSON.parse(await readFile(registry,'utf8'));
    old.threads[0].check={revision,state:'failed'};
    await writeFile(registry,JSON.stringify(old));
    await mkdir(join(local,'checks'));await writeFile(join(local,'checks',revision+'.json'),JSON.stringify({revision,state:'failed'}));
    await rm(join(f.root,'.laoban','sessions'),{recursive:true,force:true});
    const s=await state(f);assert.equal(s.check,'unverified');assert.equal(s.items.length,0);
    assert.match(await f.ok('threads'),/no outstanding deliveries/);
    assert.match(await f.ok('inbox'),/HEAD check: UNVERIFIED/);
    // Verify still identifies the integrated revision from the thread tag.
    await f.bad('verify');assert.equal((await state(f)).check,'failed');
});

test('terminal failed check is readable during a blocked handover before the delivery result is finalised',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('red.zip');
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
    const receipt=runCli(f.root,['patch','receive'],{rebaseArchive:async()=>{
        entered();await gate;return 'review.zip';
    }});
    // Race against completion so an early failure cannot hang the test.
    await Promise.race([started,receipt.then(r=>{throw Error(r.stderr+'\n'+r.stdout);})]);
    try{
        const s=await state(f);
        assert.equal(s.check,'failed');
        assert.equal(s.items[0]?.filename,'red.zip');
        assert.equal(s.items[0]?.state,'check failed');
        const session=s.items[0]?.session;assert.ok(session);
        const log=await readFile(join(f.root,'.laoban','sessions',session,'events.jsonl'),'utf8');
        assert.match(log,/"checkCompletedAt":"/);
    }finally{release();}
    assert.notEqual((await receipt).status,0);
});
