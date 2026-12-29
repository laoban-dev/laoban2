import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,readdir,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {handleRequest,rollingRequests,parseRequest} from '@laoban/manager';
import type {ManagerRequest,ManagerResult} from '@laoban/manager';
import {filesystemManagerStore,localRequestJournal,generateManagementKeys,signManagementRequest,verifyManagementRequest,evidenceCodec} from '../src';

async function fixture(t:import('node:test').TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban manager '));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const privateKey=join(root,'private.pem'),publicKey=join(root,'public.pem');
    await generateManagementKeys(privateKey,publicKey);
    const store=filesystemManagerStore(join(root,'shared'),rename),journal=localRequestJournal(join(root,'local'),rename);
    const request=(worker='worker1',action:ManagerRequest['action']='update')=>signManagementRequest({id:randomUUID(),worker,action,issuedAt:1000,...(action==='update'?{version:'2.2.1'}:{})},privateKey);
    return {root,privateKey,publicKey,store,journal,request};
}
test('signed requests bind version, target, id and action; expired and forged requests are rejected',async t=>{
    const f=await fixture(t),r=await f.request();
    await verifyManagementRequest(r,f.publicKey,1000);
    for(const changed of [{...r,version:'2.2.2'},{...r,worker:'worker2'},{...r,id:randomUUID()},{...r,action:'stop' as const}])
        await assert.rejects(verifyManagementRequest(changed,f.publicKey,1000),/Unauthenticated/);
    await assert.rejects(verifyManagementRequest(r,f.publicKey,1000+24*60*60_000+1),/Expired/);
    assert.throws(()=>parseRequest({...r,version:'https://attacker.invalid/evil'}),/Invalid/);
    assert.throws(()=>parseRequest({...r,worker:'../outside'}),/Invalid/);
});
test('duplicate request admission and lost shared result never repeat privileged operations',async t=>{
    const f=await fixture(t),r=await f.request();
    await f.store.submit(r);await assert.rejects(f.store.submit(r),{code:'EEXIST'});
    assert.deepEqual(await f.store.requests('worker1'),[r]);
    let executed=0;
    const execute=async()=>{executed++;return 'updated';};
    const first=await handleRequest(f.store,f.journal,r,execute,()=>1000);
    assert.equal(first.status,'succeeded');assert.equal(executed,1);
    const shared=join(f.root,'shared','managers','worker1','requests',r.id,'result.json');
    await rm(shared);
    assert.deepEqual(await handleRequest(f.store,f.journal,r,execute,()=>1000),first);
    assert.equal(executed,1);assert.deepEqual(await f.store.requests('worker1'),[]);
    assert.deepEqual(JSON.parse(await readFile(shared,'utf8')),first);
});
test('manager restart after persisted admission records ambiguous failure rather than reexecution',async t=>{
    const f=await fixture(t),r=await f.request();
    await f.store.submit(r);assert.equal(await f.journal.claim(r),true);
    const result=await handleRequest(f.store,f.journal,r,async()=>{assert.fail('must not execute twice');},()=>1000);
    assert.equal(result.status,'unknown');assert.match(result.message,/interrupted/);
});
test('six-manager rolling operation waits for each result before offering the next and stops at failure',async t=>{
    const f=await fixture(t),requests=await Promise.all(Array.from({length:6},(_,i)=>f.request('worker'+(i+1))));
    for(const r of requests)await f.store.publish({name:r.worker,timestamp:1000,managerVersion:'1.0.0'});
    const results:ManagerResult[]=[];
    let now=1000;
    await assert.rejects(rollingRequests(f.store,requests,()=>now,async ms=>{
        now+=ms;
        const offered=(await Promise.all(requests.map(r=>f.store.requests(r.worker)))).flat();
        assert.equal(offered.length,1);
        const r=offered[0]!;
        assert.equal(r.worker,requests[results.length]?.worker);
        await f.store.finish({id:r.id,worker:r.worker,status:r.worker==='worker4'?'failed':'succeeded',message:r.worker==='worker4'?'rollback failed':'updated'});
    },10000,r=>results.push(r)),/rollback failed/);
    assert.deepEqual(results.map(r=>r.worker),['worker1','worker2','worker3','worker4']);
    assert.deepEqual(await f.store.requests('worker5'),[]);
    assert.deepEqual(await f.store.requests('worker6'),[]);
});
test('unreachable manager and lost result prevent another rolling offer',async t=>{
    const f=await fixture(t),a=await f.request('worker1'),b=await f.request('worker2');
    await f.store.publish({name:'worker1',timestamp:1000,managerVersion:'1.0.0'});
    await f.store.publish({name:'worker2',timestamp:1000,managerVersion:'1.0.0'});
    let now=1000;
    await assert.rejects(rollingRequests(f.store,[a,b],()=>now,async ms=>{now+=ms;},1000,()=>assert.fail()),/outcome unknown/);
    assert.deepEqual(await f.store.requests('worker1'),[a]);assert.deepEqual(await f.store.requests('worker2'),[]);
    await assert.rejects(rollingRequests(f.store,[b],()=>100000,async()=>{},1000,()=>{}),/unavailable/);
});
test('metrics snapshots replace rather than append; malformed request never executes',async t=>{
    const f=await fixture(t);
    await f.store.publish({name:'worker1',timestamp:1000,managerVersion:'1.0.0'});
    const metrics={timestamp:1000,logicalCores:8,cpuPercent:10,totalMemory:16,freeMemory:12,freeDisk:100,workerStatus:'running' as const,version:'2.2.0',desiredRunning:true,restarts:0};
    await f.store.publishMetrics('worker1',metrics);
    await f.store.publishMetrics('worker1',{...metrics,timestamp:2000,cpuPercent:40});
    assert.equal((await f.store.managers())[0]?.metrics?.cpuPercent,40);
    const names=await readdir(join(f.root,'shared','managers','worker1'));
    assert.deepEqual(names.sort(),['heartbeat.json','metrics.json']);
    const r=await f.request();await f.store.submit(r);
    await writeFile(join(f.root,'shared','managers','worker1','requests',r.id,'request.json'),JSON.stringify({...r,action:'exec'}));
    assert.deepEqual(await f.store.requests('worker1'),[]);
});
test('signed manager evidence rejects forgery, cross-worker copying and unsigned results',async t=>{
    const f=await fixture(t);
    const root=join(f.root,'signed');
    const writer=filesystemManagerStore(root,rename,await evidenceCodec(f.privateKey,true));
    const reader=filesystemManagerStore(root,rename,await evidenceCodec(f.publicKey));
    const heartbeat={name:'worker1',timestamp:1000,managerVersion:'1.0.0'};
    await writer.publish(heartbeat);
    assert.deepEqual((await reader.managers())[0]?.heartbeat,heartbeat);
    const path=join(root,'managers','worker1','heartbeat.json');
    const e=JSON.parse(await readFile(path,'utf8'));
    await writeFile(path,JSON.stringify({...e,value:{...heartbeat,timestamp:2000}}));
    assert.deepEqual(await reader.managers(),[]);
    await writer.publish(heartbeat);
    const r=await f.request();
    await reader.submit(r);
    const result={id:r.id,worker:r.worker,status:'succeeded' as const,message:'updated'};
    await writer.finish(result);
    assert.deepEqual(await reader.result(r.worker,r.id),result);
    await writeFile(join(root,'managers',r.worker,'requests',r.id,'result.json'),JSON.stringify(result));
    await assert.rejects(reader.result(r.worker,r.id),/Unauthenticated manager evidence/);
});

test('corrupt request and result files do not poison other requests; diagnostics retain errors',async t=>{
    const f=await fixture(t),issues:string[]=[];
    const store=filesystemManagerStore(join(f.root,'shared'),rename,undefined,issue=>issues.push(issue));
    const bad=await f.request(),badResult=await f.request(),good=await f.request();
    for(const r of [bad,badResult,good])await store.submit(r);
    const base=join(f.root,'shared','managers','worker1','requests');
    await writeFile(join(base,bad.id,'request.json'),'{');
    await writeFile(join(base,badResult.id,'result.json'),'{');
    assert.deepEqual(await store.requests('worker1'),[good]);
    assert.equal(issues.length,2);
    assert.match(await readFile(join(base,bad.id,'request.json'),'utf8'),/\{/);
});
test('one broken manager does not hide another authenticated heartbeat',async t=>{
    const f=await fixture(t),issues:string[]=[];
    const root=join(f.root,'signed');
    const writer=filesystemManagerStore(root,rename,await evidenceCodec(f.privateKey,true));
    const reader=filesystemManagerStore(root,rename,await evidenceCodec(f.publicKey),e=>issues.push(e));
    for(const name of ['worker1','worker2'])await writer.publish({name,timestamp:1000,managerVersion:'1.0.0'});
    await writeFile(join(root,'managers','worker1','heartbeat.json'),'{');
    await writeFile(join(root,'managers','worker2','metrics.json'),'{');
    assert.deepEqual((await reader.managers()).map(v=>v.heartbeat.name),['worker2']);
    assert.match(issues.join(' '),/worker1 heartbeat/);assert.match(issues.join(' '),/worker2 metrics/);
});
test('expired offer does not execute and terminal local receipt cannot be overwritten',async t=>{
    const f=await fixture(t),r=await f.request();
    await f.store.submit(r);
    const result=await handleRequest(f.store,f.journal,r,async()=>assert.fail('expired'),()=>1000+60*60_000);
    assert.equal(result.status,'expired');assert.equal(await f.store.admission(r.worker,r.id),undefined);
    await assert.rejects(f.journal.finish({...result,status:'succeeded'}),/Conflicting management result/);
    assert.deepEqual(await f.journal.result(r.id),result);
    await rm(join(f.root,'shared','managers',r.worker,'requests',r.id,'result.json'));
    assert.deepEqual(await handleRequest(f.store,f.journal,r,async()=>assert.fail('replayed'),()=>1000+2*60*60_000),result);
});
test('admission is visible before effects and expiry during publication prevents effects',async t=>{
    const f=await fixture(t),r=await f.request();await f.store.submit(r);
    let now=1000;
    const store={...f.store,admit:async(a:import('@laoban/manager').ManagerAdmission)=>{
        await f.store.admit(a);now+=60*60_000;
    }};
    const result=await handleRequest(store,f.journal,r,async()=>assert.fail('expired during publication'),()=>now);
    assert.equal(result.status,'expired');assert.deepEqual(await store.admission(r.worker,r.id),{worker:r.worker,id:r.id,acceptedAt:1000});
});
test('rolling requests are signed at individual offer time, not at fleet start',async t=>{
    const f=await fixture(t);
    for(const name of ['worker1','worker2'])await f.store.publish({name,timestamp:1000,managerVersion:'1.0.0'});
    let now=1000;const issued:number[]=[];
    const offers=['worker1','worker2'].map(worker=>async()=>{
        issued.push(now);return signManagementRequest({id:randomUUID(),worker,action:'stop',issuedAt:now},f.privateKey);
    });
    await rollingRequests(f.store,offers,()=>now,async()=>{
        now+=500;
        for(const name of ['worker1','worker2'])for(const r of await f.store.requests(name)){
            await f.store.finish({id:r.id,worker:r.worker,status:'succeeded',message:'done'});
        }
    },10000,()=>{});
    assert.deepEqual(issued,[1000,1500]);
});
