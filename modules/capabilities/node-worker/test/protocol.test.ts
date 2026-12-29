import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
const files={paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile};
import {localWorkerStore,nativeWorkerClock} from '../src/index';
import {awaitJob,discoverWorkers,parseJcl} from '@laoban/worker';
const timing={heartbeatMs:30,pollMs:15,expiryMs:1200};
const jcl=(workerId:string,sessionId:string,args=['ok'])=>({workerId,sessionId,project:'@test/project',sha:'a'.repeat(40),args});
async function until<T>(f:()=>T|undefined|Promise<T|undefined>,ms=10000):Promise<T>{
    const end=Date.now()+ms;
    do{const value=await f();if(value)return value;await delay(20);}while(Date.now()<end);
    throw Error('Timed out waiting for worker observation');
}
async function fixture(t:TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-workers-'));
    const store=await localWorkerStore(root,files);const children:ChildProcess[]=[];
    // Ensure child processes exit before removing the communication directory.
    t.after(async()=>{for(const c of children)if(c.exitCode===null&&c.signalCode===null){c.kill('SIGKILL');await once(c,'exit');}await rm(root,{recursive:true,force:true});});
    async function start(){
        const c=spawn(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),
            join(__dirname,'../test-support/worker-child.ts'),root],{stdio:['ignore','pipe','pipe']});
        children.push(c);let output='',errors='';c.stdout.on('data',d=>output+=d);c.stderr.on('data',d=>errors+=d);
        const id=await until(()=>{if(c.exitCode!==null)throw Error(errors);return output.trim()||undefined;});
        const view=await until(async()=>(await store.workers()).find(w=>w.registration.id===id));
        return {c,id,view};
    }
    return {root,store,start};
}
test('two worker processes, independent registration, immutable JCL, busy rejection, heartbeat, evidence and stop', {timeout:30000},async t=>{
    const {root,store,start}=await fixture(t);
    const [a,b]=await Promise.all([start(),start()]);
    assert.notEqual(a.id,b.id);
    const job=jcl(a.id,'session-A',['hold']),other=jcl(a.id,'session-B'),second=jcl(b.id,'session-C');
    await store.submit(job);
    await until(async()=> (await store.state(job.sessionId)).admission?.status==='accepted');
    const busy=await until(async()=> (await store.workers()).find(w=>w.registration.id===a.id&&w.heartbeat.status==='busy'));
    const hb=busy.heartbeat;
    assert.equal(hb.startedAt,a.view.heartbeat.startedAt);
    assert.ok(hb.startedAt!==undefined&&hb.acceptedAt!==undefined);
    assert.ok(hb.acceptedAt>=hb.startedAt&&hb.timestamp>=hb.acceptedAt);
    assert.equal(a.view.heartbeat.acceptedAt,undefined);
    await store.submit(other);await store.submit(second);
    assert.deepEqual(await awaitJob(store,other,nativeWorkerClock,timing,hb),{status:'rejected',reason:'Worker busy'});
    assert.deepEqual(await awaitJob(store,second,nativeWorkerClock,timing,b.view.heartbeat),{status:'succeeded'});
    await assert.rejects(store.submit(job),{message:'JCL already exists: '+job.sessionId});assert.deepEqual(JSON.parse(await readFile(join(store.jobDirectory(job.sessionId),'jcl.json'),'utf8')),job);
    const later=await until(async()=> (await store.workers()).find(w=>w.registration.id===a.id&&w.heartbeat.timestamp>hb.timestamp));
    assert.equal(later.heartbeat.startedAt,hb.startedAt);
    assert.equal(later.heartbeat.acceptedAt,hb.acceptedAt);
    // The heartbeat writer may race the simulated deletion. Retry ENOTEMPTY
    // rather than failing before the republishing behaviour is exercised.
    await rm(join(root,'workers',a.id),{recursive:true,force:true,maxRetries:5,retryDelay:10});
    await until(async()=> (await store.workers()).some(w=>w.registration.id===a.id&&w.heartbeat.sessionId===job.sessionId));
    assert.equal(await readFile(join(store.jobDirectory(job.sessionId),'evidence.log'),'utf8'),'hold');
    await store.requestStop(a.id);
    await until(async()=> (await store.workers()).some(w=>w.registration.id===a.id&&w.heartbeat.status==='stopping'));
    await writeFile(join(store.jobDirectory(job.sessionId),'release'),'');
    assert.deepEqual(await awaitJob(store,job,nativeWorkerClock,timing,hb),{status:'succeeded'});
    await until(()=>a.c.exitCode===0);
    assert.deepEqual((await store.workers()).map(v=>v.registration.id),[b.id]);
    await store.requestStop(b.id);await until(()=>b.c.exitCode===0);
    assert.deepEqual(await store.workers(),[]);
    assert.equal(await readFile(join(store.jobDirectory(job.sessionId),'evidence.log'),'utf8'),'hold');
});
test('worker loss after acceptance preserves evidence and fails, stale cleanup never deletes JCL', {timeout:20000},async t=>{
    const {store,start}=await fixture(t),a=await start();
    const job=jcl(a.id,'lost',['hold']);await store.submit(job);
    await until(async()=>{try{return await readFile(join(store.jobDirectory(job.sessionId),'evidence.log'),'utf8');}catch(e){if(!(e instanceof Error&&'code' in e&&e.code==='ENOENT'))throw e;}});
    a.c.kill('SIGKILL');await once(a.c,'exit');
    assert.deepEqual(await awaitJob(store,job,nativeWorkerClock,timing,a.view.heartbeat),{status:'failed',reason:'Worker heartbeat expired: '+a.id});
    assert.deepEqual(await discoverWorkers(store,Date.now(),timing.expiryMs),[]);
    assert.equal(await readFile(join(store.jobDirectory(job.sessionId),'evidence.log'),'utf8'),'hold');
    assert.deepEqual(await store.state(job.sessionId),{admission:{status:'accepted'}});
});
test('failure and exceptions become explicit results; incomplete publication ignored; duplicate submissions cannot replace', {timeout:20000},async t=>{
    const {root,store,start}=await fixture(t),a=await start();
    const partial=join(root,'jcl','.offer-test');await mkdir(partial);await writeFile(join(partial,'jcl.json'),'{');
    for(const [arg,reason] of [['fail','injected failure'],['throw','injected exception']] as const){
        const job=jcl(a.id,arg,[arg]);
        const submissions=await Promise.allSettled([store.submit(job),store.submit(job)]);
        assert.deepEqual(submissions.map(s=>s.status).sort(),['fulfilled','rejected']);
        for(const submission of submissions)
            if(submission.status==='rejected')assert.deepEqual(submission.reason,Error('JCL already exists: '+job.sessionId));
        assert.deepEqual(await awaitJob(store,job,nativeWorkerClock,timing,a.view.heartbeat),{status:'failed',reason});
    }
    await store.requestStop(a.id);await until(()=>a.c.exitCode===0);
    const dead=jcl(a.id,'not-accepted');await store.submit(dead);
    assert.deepEqual(await awaitJob(store,dead,nativeWorkerClock,timing,{timestamp:0,status:'idle'}),{status:'failed',reason:'Worker heartbeat expired: '+a.id});
    assert.deepEqual(await store.state(dead.sessionId),{});
});
test('Windows rename access errors distinguish duplicate JCL from genuine failures',async t=>{
    const {root,store}=await fixture(t);
    const original=jcl('worker-1','session-1',['original']);
    await store.submit(original);
    const originalContents=await readFile(join(store.jobDirectory(original.sessionId),'jcl.json'),'utf8');
    for(const code of ['EPERM','EACCES']){
        const failure=Object.assign(Error('Injected rename failure: '+code),{code});
        const failingStore=await localWorkerStore(root,{...files,rename:async()=>{throw failure;}});
        await assert.rejects(failingStore.submit({...original,args:['replacement']}),{message:'JCL already exists: '+original.sessionId});
        await assert.rejects(failingStore.submit(jcl('worker-1','new-session')),actual=>actual===failure);
        assert.equal(await readFile(join(store.jobDirectory(original.sessionId),'jcl.json'),'utf8'),originalContents);
        assert.deepEqual((await readLocalDirectoryEntries(join(root,'jcl'))).map(entry=>entry.name),[original.sessionId]);
        // Simulate a legacy producer winning between reservation and publication.
        const raced=jcl('worker-1','race-'+code);
        const racingStore=await localWorkerStore(root,{...files,rename:async(_from,to)=>{
            await mkdir(to);await writeFile(join(to,'jcl.json'),JSON.stringify(raced));
            throw failure;
        }});
        await assert.rejects(racingStore.submit({...raced,args:['replacement']}),{message:'JCL already exists: '+raced.sessionId});
        assert.deepEqual(JSON.parse(await readFile(join(store.jobDirectory(raced.sessionId),'jcl.json'),'utf8')),raced);
        await rm(store.jobDirectory(raced.sessionId),{recursive:true});

    }
});
test('JCL validation blocks path escape and non-exact revision',()=>{
    const j=jcl('worker-1','session-1');
    assert.deepEqual(parseJcl(j),j);
    for(const bad of [{sessionId:'../escape'},{workerId:'CON'},{sha:'HEAD'},{args:'check'},{args:[]},{args:['x\0']}])
        assert.throws(()=>parseJcl({...j,...bad}),{message:'Invalid JCL: expected sessionId, workerId, project, full Git SHA and arguments'});
});
