import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,appendFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localWorkerStore} from '@laoban/node-worker';
import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
import {runCli} from '../test-support/cli-fixture';

const timing={heartbeatMs:2000,expiryMs:30000,pollMs:500};
const worker={id:'worker-one',name:'worker3'};
async function setup(t:{after:(fn:()=>Promise<void>)=>void}){
    const root=await mkdtemp(join(tmpdir(),'worker-log-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','laoban.yaml'),'name: worker-test\n');
    await writeFile(join(root,'.laoban','config.yaml'),'workers:\n  directory: communication\n');
    const store=await localWorkerStore(join(root,'communication'),{paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile});
    const now=Date.now();
    const submit=async(workerId=worker.id,workerName=worker.name)=>{
        const job=await store.submitNew({workerId,workerName,project:'worker-test',sha:'a'.repeat(40),args:['check'],sync:'none',
            script:{name:'check',directory:'.',workspace:'.',session:'session-one',rootCommand:'check'}});
        return {job,log:join(store.jobDirectory(job.sessionId),'console.log')};
    };
    const accept=async(workerId=worker.id,workerName=worker.name)=>{
        const next=await submit(workerId,workerName);
        await store.admit(next.job.sessionId,{status:'accepted'});
        return next;
    };
    const invoke=(args:string[],extra?:Partial<NonNullable<Parameters<typeof runCli>[2]>>)=>runCli(root,['admin','worker','log',...args],{
        workerClock:{now:()=>now,sleep:async()=>{throw Error('Unexpected wait');}},...extra});
    await store.publish(worker,{timestamp:now,status:'idle'});
    return {store,now,submit,accept,invoke};
}

test('log replays current job, latest accepted script, and explicit historical JCL without changing output',async t=>{
    const f=await setup(t);
    const old=await f.accept();
    await writeFile(old.log,'old log\n');
    await f.store.finish(old.job.sessionId,{status:'succeeded'});
    const active=await f.accept();
    const content='Failure report: C:/worker/report.md\n    12.34s test…';
    await writeFile(active.log,content);
    await f.store.publish(worker,{timestamp:f.now,status:'busy',sessionId:active.job.sessionId});
    // Later offers must not displace the active or most recently accepted job.
    const rejected=await f.submit();
    await f.store.admit(rejected.job.sessionId,{status:'rejected',reason:'busy'});
    await f.submit();
    assert.equal((await f.invoke(['worker3'])).stdout,content);
    assert.equal((await f.invoke([worker.id,'--jcl',old.job.sessionId])).stdout,'old log\n');
    await f.store.finish(active.job.sessionId,{status:'failed',reason:'test failure'});
    await f.store.publish(worker,{timestamp:f.now,status:'idle'});
    assert.equal((await f.invoke(['worker3','--follow'])).stdout,content);
    await f.store.unregister(worker.id);
    assert.equal((await f.invoke(['worker3'])).stdout,content);
    await f.store.publish({id:'new-incarnation',name:worker.name},{timestamp:f.now,status:'idle'});
    assert.equal((await f.invoke(['worker3'])).stdout,content);
});

test('follow drains final bytes, preserves split UTF-8 and never switches JCL',async t=>{
    const f=await setup(t),active=await f.accept();
    const utf8=Buffer.from('…');
    await writeFile(active.log,Buffer.concat([Buffer.from('start '),utf8.subarray(0,1)]));
    await f.store.publish(worker,{timestamp:f.now,status:'busy',sessionId:active.job.sessionId});
    let sleeps=0;
    const result=await f.invoke(['worker3','--follow'],{workerClock:{now:()=>f.now,sleep:async ms=>{
        assert.equal(ms,timing.pollMs);sleeps++;
        await appendFile(active.log,Buffer.concat([utf8.subarray(1),Buffer.from('\nfinal without newline')]));
        await f.store.finish(active.job.sessionId,{status:'succeeded'});
        const next=await f.accept();
        await writeFile(next.log,'unrelated');
        await f.store.publish(worker,{timestamp:f.now,status:'busy',sessionId:next.job.sessionId});
    }}});
    assert.equal(result.status,0,result.stderr);
    assert.equal(result.stdout,'start …\nfinal without newline');
    assert.equal(sleeps,1);
});

test('log rejects ambiguous names, wrong ownership and unfinished jobs whose worker disappeared',async t=>{
    const f=await setup(t),active=await f.accept();
    await writeFile(active.log,'partial');
    await f.store.publish(worker,{timestamp:f.now,status:'busy',sessionId:active.job.sessionId});
    await f.store.publish({id:'worker-other',name:worker.name},{timestamp:f.now,status:'idle'});
    assert.match((await f.invoke(['worker3'])).stderr,/Ambiguous worker name/);
    assert.match((await f.invoke(['worker-other','--jcl',active.job.sessionId])).stderr,/No matching JCL/);
    assert.match((await f.invoke([worker.id,'--jcl','../escape'])).stderr,/Invalid worker or session identifier/);
    await f.store.unregister(worker.id);
    const incomplete=await f.invoke([worker.id,'--follow']);
    assert.equal(incomplete.status,1);
    assert.equal(incomplete.stdout,'partial');
    assert.match(incomplete.stderr,/no definitive result/);
});

test('follow waits for console creation, then replays the completed file',async t=>{
    const f=await setup(t),active=await f.accept();
    await f.store.publish(worker,{timestamp:f.now,status:'busy',sessionId:active.job.sessionId});
    assert.match((await f.invoke(['worker3'])).stderr,/No console output recorded yet/);
    const result=await f.invoke(['worker3','--follow'],{workerClock:{now:()=>f.now,sleep:async()=>{
        await writeFile(active.log,'ready');
        await f.store.finish(active.job.sessionId,{status:'succeeded'});
    }}});
    assert.equal(result.status,0,result.stderr);
    assert.equal(result.stdout,'ready');
});
