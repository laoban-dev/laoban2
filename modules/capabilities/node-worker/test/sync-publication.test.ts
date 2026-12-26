import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
import {localWorkerStore} from '../src/index';
import type {Jcl} from '@laoban/worker';

const files={paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile};
test('bundle and JCL are published together, a failed producer leaves no offer',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-sync-publish-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const store=await localWorkerStore(root,files);
    const job:Jcl={workerId:'worker-1',sessionId:'sync-1',project:'@test/project',sha:'a'.repeat(40),args:[],sync:'full'};
    await assert.rejects(store.submit(job),/transfer mode/);
    await assert.rejects(store.submit({...job,args:['check']},async path=>writeFile(path,'bundle')),/Invalid JCL/);
    await assert.rejects(store.submit({...job,sync:'bogus'} as unknown as Jcl),/Invalid JCL/);
    await assert.rejects(store.submit(job,async path=>{
        await writeFile(path,'partial');
        assert.deepEqual(await store.offers(job.workerId),[]);
        throw Error('producer failed');
    }),/producer failed/);
    assert.deepEqual(await store.offers(job.workerId),[]);
    await store.submit(job,async path=>{
        await writeFile(path,'complete');
        assert.deepEqual(await store.offers(job.workerId),[]);
    });
    assert.deepEqual(await store.offers(job.workerId),[job]);
    assert.equal(await readFile(join(store.jobDirectory(job.sessionId),'repository.bundle'),'utf8'),'complete');
    await assert.rejects(store.submit({...job,sessionId:'sync-2',sync:'none'},async path=>writeFile(path,'unexpected')),/transfer mode/);
    await store.publish({id:job.workerId,name:'worker'},{timestamp:1,status:'idle',repositories:{[job.project]:job.sha}});
    assert.deepEqual((await store.workers())[0]?.heartbeat.repositories,{[job.project]:job.sha});
});

test('independent dated JCL allocation reserves unique numbers across concurrent producers',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-jcl-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const clock=()=>new Date('2026-12-26T12:00:00Z');
    const a=await localWorkerStore(root,files,clock),b=await localWorkerStore(root,files,clock);
    const request:Omit<Jcl,'sessionId'>={workerId:'worker-1',project:'project',sha:'a'.repeat(40),args:[],sync:'full'};
    let release:()=>void=()=>assert.fail('Producer not started');
    const gate=new Promise<void>(resolve=>{release=resolve;});
    let ready:()=>void=()=>assert.fail('Producer not started');
    const started=new Promise<void>(resolve=>{ready=resolve;});
    const first=a.submitNew(request,async path=>{await writeFile(path,'first');ready();await gate;});
    await started;
    try{
        assert.deepEqual(await b.offers(request.workerId),[]);
        const others=await Promise.all([b.submitNew(request,path=>writeFile(path,'second')),a.submitNew(request,path=>writeFile(path,'third'))]);
        assert.deepEqual(others.map(j=>j.sessionId).sort(),['2026-12-26-002','2026-12-26-003']);
        assert.deepEqual((await a.offers(request.workerId)).map(j=>j.sessionId).sort(),['2026-12-26-002','2026-12-26-003']);
    }finally{release();await first;}
    assert.equal((await first).sessionId,'2026-12-26-001');
    assert.deepEqual((await a.offers(request.workerId)).map(j=>j.sessionId).sort(),['2026-12-26-001','2026-12-26-002','2026-12-26-003']);
    await assert.rejects(b.submitNew(request,async()=>{throw Error('bundle creation failed');}),/bundle creation failed/);
    assert.deepEqual((await a.offers(request.workerId)).map(j=>j.sessionId).sort(),['2026-12-26-001','2026-12-26-002','2026-12-26-003']);
    const nextDay=await localWorkerStore(root,files,()=>new Date('2026-12-27T00:00:00Z'));
    const next=await nextDay.submitNew({...request,sync:'none'});
    assert.equal(next.sessionId,'2026-12-27-001');
});
