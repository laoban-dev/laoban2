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
