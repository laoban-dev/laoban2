import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
import {localWorkerStore,observeLocalWorkerStore,inspectWorkerPool,inspectWorkerConsole} from '../src';

const filesystem={paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile};

test('pool inspection is observational and shares current JCL evidence, expiry and capacity semantics',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-worker-read-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const path=join(root,'pool'),observer=observeLocalWorkerStore(path,filesystem);
    const now=100000;
    assert.deepEqual(Object.keys(observer).sort(),['job','jobDirectory','jobs','state','workers']);
    assert.deepEqual((await inspectWorkerPool(observer,now,30000)).live,[]);
    await assert.rejects(stat(path),{code:'ENOENT'});
    const store=await localWorkerStore(path,filesystem);
    const sha='a'.repeat(40);
    const job=await store.submitNew({workerId:'busy',project:'other-project',sha,sync:'none',args:['check','--workers=3'],
        script:{name:'check',directory:'.',workspace:'.',session:'project-session',rootCommand:'patch-receive'}});
    await store.admit(job.sessionId,{status:'accepted'});
    await writeFile(join(store.jobDirectory(job.sessionId),'console.log'),'    1.00s compile…\n');
    await store.publish({id:'busy',name:'worker'},{timestamp:now-10,startedAt:now-6000,acceptedAt:now-2000,status:'busy',
        execution:true,sessionId:job.sessionId,concurrency:{localWorkers:8}});
    await store.publish({id:'idle',name:'worker'},{timestamp:now,status:'idle',execution:true});
    await store.publish({id:'old',name:'old'},{timestamp:now-30000,status:'idle',execution:true});
    await store.publish({id:'wrong',name:'wrong'},{timestamp:now,status:'busy',sessionId:job.sessionId,execution:true});
    const pool=await inspectWorkerPool(observer,now,30000);
    assert.equal(pool.summary,'1 available, 2 busy, 0 stopping, 0 without execution capability, 1 expired');
    const row=pool.live.find(v=>v.registration.id==='busy');
    assert.equal(row?.diagnostics.heartbeatAgeMs,10);
    assert.equal(row?.diagnostics.uptimeMs,6000);
    assert.equal(row?.diagnostics.job?.elapsedMs,2000);
    assert.equal(row?.diagnostics.job?.revision,sha);
    assert.equal(row?.diagnostics.job?.project,'other-project');
    assert.equal(row?.diagnostics.job?.session,'project-session');
    assert.equal(row?.diagnostics.job?.lastStage,'1.00s compile…');
    assert.equal(row?.diagnostics.job?.workerOverride,3);
    assert.equal(pool.live.find(v=>v.registration.id==='wrong')?.diagnostics.job,undefined);
    assert.equal(pool.expired[0]?.heartbeatAgeMs,30000);
    assert.equal((await inspectWorkerPool(observer,now,30000)).expired.length,1);
    assert.equal((await store.workers()).length,4);
    assert.equal((await inspectWorkerConsole(observer,'idle')).kind,'unavailable');
    assert.equal((await inspectWorkerConsole(observer,'wrong',job.sessionId)).kind,'unavailable');
    assert.equal((await inspectWorkerConsole(observer,'busy','../secret')).kind,'unavailable');
    assert.equal((await inspectWorkerConsole(observer,'worker',job.sessionId)).kind,'unavailable');
    assert.deepEqual(await inspectWorkerConsole(observer,'busy',job.sessionId),
        {kind:'console',sessionId:job.sessionId,text:'    1.00s compile…\n',truncated:false});
    await writeFile(join(store.jobDirectory(job.sessionId),'console.log'),'x'.repeat(70000)+'\nlast line');
    const tail=await inspectWorkerConsole(observer,'busy');
    assert.equal(tail.kind,'console');
    if(tail.kind==='console'){
        assert.equal(tail.truncated,true);
        assert.equal(Buffer.byteLength(tail.text),65536);
        assert.ok(tail.text.endsWith('last line'));
    }
    await store.finish(job.sessionId,{status:'succeeded'});
    await store.unregister('busy');
    assert.equal((await inspectWorkerConsole(observer,'busy',job.sessionId)).kind,'console');
    assert.equal((await inspectWorkerConsole(observer,'busy')).kind,'console');
    await rm(join(store.jobDirectory(job.sessionId),'console.log'));
    assert.equal((await inspectWorkerConsole(observer,'busy')).kind,'unavailable');
});
