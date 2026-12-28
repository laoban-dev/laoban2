import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {ScriptExecutor} from '@laoban/command-script';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {deferred,waitForChecks,status,identity,configure,arrival} from '../../test-support/batch-receive-support';

test('batch commits oldest first, skips genuine conflicts, offers exact revisions concurrently and exposes live task sessions',async t=>{
    const f=await deliveryFixture(runCli,t);await configure(f,true);
    await arrival(await f.make('first.zip',identity('first'),'other.txt','first\n'),1);
    await arrival(await f.make('conflict.zip',identity('conflict'),'source.txt','conflicting\n'),2);
    await arrival(await f.make('last.zip',identity('last'),'third.txt','last\n'),3);
    await f.put('source.txt','human\n');f.git('add','source.txt');f.git('commit','-qm','human edit');
    const held=deferred(),ready=deferred(),started=new Map<string,string>();
    const executor:ScriptExecutor=async(_c,_s,request,_args,options,_onSession,evidence)=>{
        assert.ok('name' in request);assert.equal(request.name,'check');assert.equal(options.worker,true);
        assert.ok(evidence?.delivery);const {revision,filename}=evidence.delivery;
        assert.match(f.git('show','-s','--format=%B',revision),/Development-Thread: remote-workers/);
        evidence.onWorkerDispatch?.();await evidence.onWorkerAssigned?.('worker-'+filename);
        started.set(filename,revision);if(started.size===2)ready.resolve();await held.promise;evidence.onWorkerRevision?.(revision);
    };
    const receiving=runCli(f.root,['patch','receive'],{scriptExecutor:executor});
    try{
        await waitForChecks(receiving,ready.promise,()=> 'expected first.zip and last.zip, started: '+[...started.keys()].join(', '));
        assert.equal(f.sha(),started.get('last.zip'));
        assert.equal(f.git('rev-parse','HEAD~1'),started.get('first.zip'));
        assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'human\n');
        const rows=(await status(f)).items;
        for(const filename of ['first.zip','last.zip']){
            const row=rows.find(r=>r.filename===filename);assert.ok(row);
            assert.equal(row.state,'check offered');assert.equal(row.title,'Remote Workers');
            assert.equal(row.revision,started.get(filename));assert.ok(row.session);assert.equal(row.reason,'Worker: worker-'+filename);
        }
        assert.equal(new Set(rows.filter(r=>r.state==='check offered').map(r=>r.session)).size,2);
        assert.ok(rows.every(r=>typeof r.number==='number'));assert.equal(new Set(rows.map(r=>r.number)).size,3);
        assert.ok(rows.some(r=>r.filename==='conflict.zip'&&r.state==='rebase required'&&r.archive));
        const rendered=await f.ok('status');assert.match(rendered,/Remote Workers/);assert.match(rendered,/check offered/);
        const history=await f.ok('status','--all','--json');assert.match(history,/"task": "Remote Workers"/);
    }finally{held.resolve();await receiving;}
    const result=await receiving;assert.notEqual(result.status,0,result.stdout);
    assert.match(result.stdout,/2 integrated and verified, 1 failed \(1 rebase required\)/);
    assert.match(result.stdout,/Queuing laoban check — Remote Workers — #\d+ \(attempt 1\)/);
    assert.match(result.stdout,/Verification offered — Remote Workers — #\d+ \(attempt 1\) to worker-first\.zip/);
    assert.equal((await status(f)).items.filter(r=>r.state==='check offered').length,0);
    const count=(await readdir(f.root)).filter(n=>n.startsWith('review-')).length;
    assert.equal((await f.ok('receive')).trim(),'No new deliveries.');
    assert.equal((await readdir(f.root)).filter(n=>n.startsWith('review-')).length,count);
    await f.make('fresh.zip',identity('fresh'),'other.txt','another edit\n');
    const fresh=await f.ok('receive','--defer-check');
    assert.match(fresh,/Receiving Remote Workers — #\d+ \(attempt 1\)/);
    assert.doesNotMatch(fresh,/conflict.zip|REBASE ALREADY REQUESTED/);
});
