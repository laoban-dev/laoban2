import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {ScriptExecutor} from '@laoban/command-script';
import {nativeDeliveryAccess,gitProjectRoot} from "@laoban/node-git";
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {deferred,waitForChecks,status,identity,configure,arrival} from '../../test-support/batch-receive-support';

test('without worker dispatch, all deliveries commit before one shared local check',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,false);
    await arrival(await f.make('first.zip',{...identity('first'),thread:{id:'first-task',title:'First Task'}},'other.txt'),1);
    await arrival(await f.make('last.zip',identity('last'),'third.txt','changed\n'),2);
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
        assert.ok(rows.some(r=>r.filename==='first.zip'&&r.state==='check pending'));
        assert.ok(rows.some(r=>r.filename==='last.zip'&&r.state==='check pending'));
        assert.equal(f.sha(),started[0]);assert.equal(await readFile(join(f.root,'third.txt'),'utf8'),'changed\n');
    }finally{held.resolve();await receiving;}
    const result=await receiving;assert.equal(result.status,0,result.stderr);assert.equal(started.length,1);
    assert.equal(f.sha(),started[0]);assert.match(result.stdout,/2 integrated and verified/);
    assert.match(result.stdout,/Receiving First Task — #\d+ — first\.zip\nReceiving Remote Workers — #\d+ — last\.zip\n2 deliveries committed. Checking together at [a-f0-9]{12}\./);
    assert.doesNotMatch(result.stdout,/Verification queued|Local batch check includes|Patch:|Commit:|Committed [a-f0-9]{40}|\(attempt 1\)|check PASSED/);
    assert.equal(result.stdout.match(/first\.zip/g)?.length,1);
    assert.equal(result.stdout.match(/last\.zip/g)?.length,1);
    const history=JSON.parse(await f.ok('status','--all','--json')) as {rows:{session:string;filename:string;revision:string;check:boolean;batch:{revision:string;session:string;members:{filename:string}[]}}[]};
    assert.equal(history.rows.length,2);
    assert.ok(history.rows.every(r=>r.check&&r.batch.revision===f.sha()&&r.batch.members.length===2));
    assert.equal(new Set(history.rows.map(r=>r.revision)).size,2);
    for(const row of history.rows){
        const recorded=JSON.parse(await readFile(join(f.root,'.laoban','sessions',row.session,'result.json'),'utf8')).completionMetadata.delivery;
        assert.equal(row.revision.length,40);assert.equal(recorded.revision,row.revision);
        assert.match(recorded.message,/fix: verified change\n\nExplain purpose/);
    }
    assert.equal(f.git('rev-parse','laoban/thread/first-task'),f.git('rev-parse','HEAD~1'));
    assert.equal(f.git('rev-parse','laoban/thread/remote-workers'),f.sha());
    assert.match(await f.ok('status'),/shared with #\d+/);
    assert.deepEqual((await status(f)).items,[]);
});


test('interrupted later integration defers the check until receipt recovery',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,false);
    await arrival(await f.make('first.zip',identity('first'),'other.txt'),1);
    await arrival(await f.make('last.zip',identity('last'),'third.txt'),2);
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    let commits=0,checks=0;
    const executor:ScriptExecutor=async()=>{checks++;};
    const interrupted=await runCli(f.root,['patch','receive'],{scriptExecutor:executor,patchAccess:{...adapter,commit:async(...args)=>{
        if(++commits===2)throw Error('interrupted');return adapter.commit(...args);
    }}});
    assert.notEqual(interrupted.status,0);assert.equal(checks,0);
    assert.match(interrupted.stdout,/Local check deferred/);
    assert.match(f.git('log','-1','--format=%B'),/Change-Id: first/);
    const recovered=await runCli(f.root,['patch','receive'],{scriptExecutor:executor});
    assert.equal(recovered.status,0,recovered.stderr);assert.equal(checks,1);
    assert.match(f.git('log','-1','--format=%B'),/Change-Id: last/);
    assert.equal(f.git('status','--porcelain'),'');assert.deepEqual((await status(f)).items,[]);
});

test('a moving HEAD during a shared local check does not verify any member',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,false);
    await arrival(await f.make('first.zip',identity('first'),'other.txt'),1);
    await arrival(await f.make('last.zip',identity('last'),'third.txt'),2);
    let checks=0;
    const executor:ScriptExecutor=async()=>{
        checks++;await f.put('source.txt','external change\n');
        f.git('add','source.txt');f.git('commit','-qm','external change during check');
    };
    const r=await runCli(f.root,['patch','receive'],{scriptExecutor:executor});
    assert.equal(r.status,0,r.stderr);assert.equal(checks,1);
    assert.match(r.stdout,/not proof for a single revision/);assert.match(r.stdout,/check INCONCLUSIVE/);
    const rows=(await status(f)).items.filter(r=>r.state==='check inconclusive');
    assert.deepEqual(rows.map(r=>r.filename).sort(),['first.zip','last.zip']);
});

test('an unattributed shared check still permits handovers for its recorded members',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});await configure(f,false);
    await arrival(await f.make('task-list.zip',{...identity('first'),thread:{id:'tasks-and-patchs',title:'Tasks and Patchs'}},'other.txt'),1);
    await arrival(await f.make('quality.zip',{...identity('last'),thread:{id:'quality-ratchets',title:'Quality Ratchets'}},'third.txt','changed\n'),2);
    const receive=await f.bad('receive');
    assert.match(receive.stdout,/Shared local check/);
    const head=f.sha(),rows=(await status(f)).items;
    const quality=rows.find(r=>r.filename==='quality.zip')!,list=rows.find(r=>r.filename==='task-list.zip')!;
    assert.ok(quality?.number&&list?.number);
    let clipboard='';
    const run=(number?:number)=>runCli(f.root,['task','resolve',...(number?[String(number)]:[])],{copyToClipboard:async text=>{clipboard=text;}});
    const automatic=await run();
    assert.equal(automatic.status,0,automatic.stderr);assert.match(automatic.stdout,/Quality Ratchets/);
    assert.match(automatic.stdout,/AI instructions copied to clipboard/);
    assert.match(clipboard,/cause is unknown/);assert.match(clipboard,/Failure report:/);
    assert.match(clipboard,new RegExp('number: '+quality.number));
    assert.match(clipboard,new RegExp('Checked revision: '+head));
    assert.match(clipboard,/Review ZIP:/);
    const explicit=await run(list.number);
    assert.equal(explicit.status,0,explicit.stderr);assert.match(explicit.stdout,/Tasks and Patchs/);
    assert.match(clipboard,new RegExp('number: '+list.number));
    assert.match(clipboard,new RegExp('Verification session: '+quality.session));
    assert.match(clipboard,new RegExp('Checked revision: '+head));
    assert.equal(f.sha(),head);
    clipboard='';const exhausted=await run();
    assert.equal(exhausted.status,0,exhausted.stderr);assert.equal(clipboard,'');
});
