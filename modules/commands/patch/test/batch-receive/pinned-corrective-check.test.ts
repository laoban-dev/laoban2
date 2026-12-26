import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {ScriptExecutor} from '@laoban/command-script';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {deferred,waitForChecks,type StatusRow,status,identity,configure} from '../../test-support/batch-receive-support';

test('a corrective delivery running on a worker is received but not verified until the pinned check completes',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,true);
    await f.make('conflict.zip',identity('conflict'),'source.txt','conflict\n');
    await f.put('source.txt','human\n');f.git('add','source.txt');f.git('commit','-qm','human');
    const initial=await runCli(f.root,['patch','receive']);assert.notEqual(initial.status,0);
    const original=(await status(f)).items.find(i=>i.filename==='conflict.zip')!;assert.ok(original.number&&original.session);
    const ref={number:original.number,session:original.session,key:'remote-workers/conflict'};
    const correction=await f.make('correction.zip',{...identity('correction'),resolves:[ref]},'source.txt','fixed\n');
    const held=deferred(),ready=deferred(),started=new Map<string,string>();
    const executor:ScriptExecutor=async(_c,_s,_request,_args,_options,_onSession,evidence)=>{
        assert.ok(evidence?.delivery);const {revision,filename}=evidence.delivery;
        evidence.onWorkerDispatch?.();await evidence.onWorkerAssigned?.('worker');
        started.set(filename,revision);ready.resolve();await held.promise;evidence.onWorkerRevision?.(revision);
    };
    const receiving=runCli(f.root,['patch','receive','--file',correction],{scriptExecutor:executor});
    try{
        await waitForChecks(receiving,ready.promise,()=> 'expected correction.zip, started: '+[...started.keys()].join(', '));
        const live=JSON.parse(await f.ok('status','--json')) as {items:StatusRow[];links:{state:string}[]};
        assert.ok(live.items.some(i=>i.session===original.session));
        assert.equal(live.links[0]?.state,'received — check offered');
        assert.match(await f.ok('status'),/Wait \/ check status/);
        // Another commit can arrive while the worker checks the earlier revision.
        await f.put('third.txt','parallel\n');f.git('add','third.txt');f.git('commit','-qm','parallel work');
    }finally{held.resolve();await receiving;}
    const result=await receiving;assert.equal(result.status,0,result.stderr);
    const complete=JSON.parse(await f.ok('status','--json')) as {items:StatusRow[];links:{state:string}[]};
    assert.equal(complete.links[0]?.state,'verified');
    assert.ok(!complete.items.some(i=>i.session===original.session));
});
