import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {ScriptExecutor} from '@laoban/command-script';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {deferred,waitForChecks,status,identity,configure,arrival} from '../../test-support/batch-receive-support';

test('without worker dispatch, local checks finish before the next integration and still commit before checking',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,false);
    await arrival(await f.make('first.zip',identity('first'),'other.txt'),1);
    await arrival(await f.make('last.zip',identity('last'),'third.txt'),2);
    const held=deferred(),ready=deferred(),started:string[]=[];
    const executor:ScriptExecutor=async(_c,_s,_r,_a,options,_onSession,evidence)=>{
        assert.equal(options.local,true);assert.ok(evidence?.delivery);
        const revision=evidence.delivery.revision;assert.equal(f.sha(),revision);
        started.push(revision);if(started.length===1){ready.resolve();await held.promise;}
        assert.equal(f.sha(),revision);
    };
    const receiving=runCli(f.root,['patch','receive'],{scriptExecutor:executor});
    try{
        await waitForChecks(receiving,ready.promise,()=> 'expected first local check, started: '+started.length);
        const rows=(await status(f)).items;
        assert.ok(rows.some(r=>r.filename==='first.zip'&&r.state==='check running'));
        assert.ok(rows.some(r=>r.filename==='last.zip'&&r.state==='ready'));
        assert.equal(f.sha(),started[0]);assert.equal(await readFile(join(f.root,'third.txt'),'utf8'),'original\n');
    }finally{held.resolve();await receiving;}
    const result=await receiving;assert.equal(result.status,0,result.stderr);assert.equal(started.length,2);
    assert.equal(f.sha(),started[1]);assert.match(result.stdout,/2 integrated, 0 rebase required/);
});
