import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {WorkerRegistration,WorkerTiming} from '@laoban/worker';
import {isDocumentObject} from '@laoban/config-discovery';
import {runCli} from '../test-support/cli-fixture';
test('admin worker commands use configured directory; list and stop are filesystem operations',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-worker-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await writeFile(join(root,'.laoban','laoban.yaml'),'name: worker-test\n');
    const missing=await runCli(root,['admin','worker','list']);assert.equal(missing.status,1);assert.equal(missing.stderr,'Configure workers.directory in .laoban/config.yaml\n');
    await writeFile(join(root,'.laoban','config.yaml'),'workers:\n  directory: communication\n');
    const calls:(WorkerRegistration|WorkerTiming)[]=[];
    const started=await runCli(root,['admin','worker','start','--name','test worker'],{
        workerRegistration:name=>{assert.ok(name);return {id:'worker-one',name};},
        startWorker:async(store,reg,config,onStart)=>{
            calls.push(reg,config);await store.publish(reg,{timestamp:Date.now(),status:'idle'});onStart();
        }
    });
    assert.equal(started.status,0,started.stderr);assert.equal(started.stdout,'Worker worker-one registered (Git synchronisation and scripts)\n');
    assert.deepEqual(calls,[{id:'worker-one',name:'test worker'},{directory:'communication',heartbeatMs:2000,expiryMs:30000,pollMs:500}]);
    const list=await runCli(root,['admin','worker','list','--json']);assert.equal(list.status,0,list.stderr);
    const workers:unknown=JSON.parse(list.stdout);assert.ok(Array.isArray(workers));assert.equal(workers.length,1);
    const worker:unknown=workers[0];assert.ok(isDocumentObject(worker)&&isDocumentObject(worker.heartbeat));
    assert.deepEqual(worker.registration,{id:'worker-one',name:'test worker'});assert.equal(worker.heartbeat.status,'idle');
    const stop=await runCli(root,['admin','worker','stop','worker-one']);assert.equal(stop.status,0,stop.stderr);
    assert.equal(stop.stdout,'Stop requested: worker-one\n');
    const bad=await runCli(root,['admin','worker','stop','../escape']);assert.equal(bad.status,1);assert.equal(bad.stderr,'Invalid worker or session identifier: ../escape\n');
});
