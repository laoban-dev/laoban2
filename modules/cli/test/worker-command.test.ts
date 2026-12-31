import {defaultPool} from '@laoban/node-manager';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {workerCommunicationDirectory} from '@laoban/node-worker';
import type {WorkerRegistration,WorkerTiming} from '@laoban/worker';
import {isDocumentObject} from '@laoban/config-discovery';
import {runCli} from '../test-support/cli-fixture';
test('admin worker commands use configured directory; list and stop are filesystem operations',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-worker-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await writeFile(join(root,'.laoban','laoban.yaml'),'name: worker-test\n');
    await writeFile(join(root,'.laoban','config.yaml'),'workers:\n  directory: communication\n');
    const calls:(WorkerRegistration|WorkerTiming)[]=[];
    const directories:(string|undefined)[]=[];
    const started=await runCli(root,['admin','worker','start','--name','test worker'],{
        workerRegistration:name=>{assert.ok(name);return {id:'worker-one',name};},
        defaultWorkerWorkspace:()=>join(root,'default'),
        startWorker:async(store,reg,config,onStart,workingDirectory)=>{
            directories.push(workingDirectory);calls.push(reg,config);await store.publish(reg,{timestamp:Date.now(),status:'idle'});onStart();
        }
    });
    assert.equal(started.status,0,started.stderr);assert.equal(started.stdout,'Worker test worker registered (ID: worker-one; persistent cache; Git synchronisation and scripts)\n');
    assert.deepEqual(calls,[{id:'worker-one',name:'test worker'},{directory:'communication',dispatch:false,heartbeatMs:2000,expiryMs:30000,pollMs:500}]);
    assert.deepEqual(directories,[join(root,'default')]);
    const list=await runCli(root,['admin','worker','list','--json']);assert.equal(list.status,0,list.stderr);
    const workers:unknown=JSON.parse(list.stdout);assert.ok(Array.isArray(workers));assert.equal(workers.length,1);
    const worker:unknown=workers[0];assert.ok(isDocumentObject(worker)&&isDocumentObject(worker.heartbeat));
    assert.deepEqual(worker.registration,{id:'worker-one',name:'test worker'});assert.equal(worker.heartbeat.status,'idle');
    const stop=await runCli(root,['admin','worker','stop','worker-one']);assert.equal(stop.status,0,stop.stderr);
    assert.equal(stop.stdout,'Stop requested: worker-one\n');
    const bad=await runCli(root,['admin','worker','stop','../escape']);assert.equal(bad.status,1);assert.equal(bad.stderr,'Invalid worker or session identifier: ../escape\n');
});

test('unnamed startup uses a temporary cache even with a configured persistent root',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-worker-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','laoban.yaml'),'name: worker-test\n');
    await writeFile(join(root,'.laoban','config.yaml'),'workers:\n  directory: communication\n  workingDirectory: persistent\n');
    const directories:(string|undefined)[]=[];
    const registrations:WorkerRegistration[]=[];
    const startWorker:NonNullable<Parameters<typeof runCli>[2]>['startWorker']=async(_store,reg,_config,onStart,workingDirectory)=>{
        directories.push(workingDirectory);registrations.push(reg);onStart();
    };
    const unnamed=await runCli(root,['admin','worker','start'],{startWorker});
    assert.equal(unnamed.status,0,unnamed.stderr);
    const auto=registrations[0]!;
    assert.match(auto.id,/^worker-[0-9a-f-]{36}$/);
    assert.equal(auto.name,auto.id);
    assert.equal(unnamed.stdout,'Worker '+auto.name+' registered (ID: '+auto.id+'; temporary cache; Git synchronisation and scripts)\n');
    const named=await runCli(root,['admin','worker','start','--name','stable'],{startWorker});
    assert.equal(named.status,0,named.stderr);
    assert.equal(registrations[1]!.name,'stable');
    assert.notEqual(registrations[1]!.id,'stable');
    assert.deepEqual(directories,[undefined,join(root,'persistent')]);
});

test('worker communication defaults to the user home, and overrides resolve from the workspace',()=>{
    const root=join(tmpdir(),'worker project');
    assert.equal(workerCommunicationDirectory(root),join(homedir(),'.laoban','worker-communication'));
    assert.equal(workerCommunicationDirectory(root,'communication'),resolve(root,'communication'));
    const other=join(tmpdir(),'another communication root');
    assert.equal(workerCommunicationDirectory(root,other),other);
});
test('start, list and stop use the same default communication root without configuration',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-worker-default-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await writeFile(join(root,'.laoban','laoban.yaml'),'name: worker-test\n');
    const roots:string[]=[];
    const unfinished=join(root,'unfinished-pool');await mkdir(unfinished);
    const overrides:NonNullable<Parameters<typeof runCli>[2]>={
        discoverPool:()=>defaultPool(unfinished),
        workerCommunicationDirectory:(workspace,directory)=>{
            assert.equal(workspace,root);assert.equal(directory,undefined);
            const shared=join(root,'default-communication');roots.push(shared);return shared;
        },
        workerRegistration:()=>({id:'worker-default',name:'worker-default'}),
        startWorker:async(store,reg,config,started,workingDirectory)=>{
            assert.equal(config.dispatch,false);assert.equal(workingDirectory,undefined);
            await store.publish(reg,{timestamp:Date.now(),status:'idle'});started();
        }
    };
    const initial=await runCli(root,['admin','worker','list'],overrides);
    assert.equal(initial.status,0,initial.stderr);assert.equal(initial.stdout,'No live workers\n');
    const start=await runCli(root,['admin','worker','start'],overrides);
    assert.equal(start.status,0,start.stderr);
    const list=await runCli(root,['admin','worker','list'],overrides);
    assert.equal(list.status,0,list.stderr);assert.match(list.stdout,/worker-default.*idle/);
    const stop=await runCli(root,['admin','worker','stop','worker-default'],overrides);
    assert.equal(stop.status,0,stop.stderr);
    assert.deepEqual(roots,Array(4).fill(join(root,'default-communication')));
});

test('explicit machine configuration works outside a project; paths resolve beside the file',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-explicit-worker-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const machine=join(root,'machine');
    await mkdir(machine);
    await writeFile(join(machine,'worker.yaml'),'localWorkers: 4\nworkers:\n  directory: communication\n  workingDirectory: persistent\n');
    const config=['--config','machine/worker.yaml'];
    const overrides:NonNullable<Parameters<typeof runCli>[2]>={
        workerRegistration:()=>({id:'worker-machine',name:'stable'}),
        startWorker:async(store,reg,settings,started,workingDirectory,runtime)=>{
            assert.equal(workingDirectory,join(machine,'persistent'));
            assert.equal(runtime?.local.workers,4);
            assert.equal(settings.directory,'communication');
            await store.publish(reg,{timestamp:Date.now(),status:'idle'});
            started();
        },
        workerCommunicationDirectory:(directory,configured)=>{
            assert.equal(directory,machine);
            return workerCommunicationDirectory(directory,configured);
        }
    };
    const start=await runCli(root,['admin','worker','start','--name','stable',...config],overrides);
    assert.equal(start.status,0,start.stderr);
    const list=await runCli(root,['admin','worker','list',...config],overrides);
    assert.equal(list.status,0,list.stderr);assert.match(list.stdout,/stable.*idle/);
    const stop=await runCli(root,['admin','worker','stop','worker-machine',...config],overrides);
    assert.equal(stop.status,0,stop.stderr);
    const missing=await runCli(root,['admin','worker','list','--config','missing.yaml'],overrides);
    assert.equal(missing.status,1);assert.match(missing.stderr,/runtime configuration not found/);
    await writeFile(join(machine,'worker.yaml'),'workers: false\n');
    const invalid=await runCli(root,['admin','worker','list',...config],overrides);
    assert.equal(invalid.status,1);assert.match(invalid.stderr,/workers/);
});

test('an active SMB-only host discovers ordinary workers without signing keys or an enrolment',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-smb-only-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await writeFile(join(root,'.laoban','laoban.yaml'),'name: worker-test\n');
    const pool=join(root,'pool'),shared=join(pool,'communication');
    await mkdir(shared,{recursive:true});
    await writeFile(join(pool,'pool.json'),JSON.stringify({version:1,id:'12345678-1234-1234-1234-123456789abc',host:'DEVPC'}));
    const discoverPool=()=>defaultPool(pool);
    const started=await runCli(root,['admin','worker','start','--name','PC1'],{discoverPool,
        workerRegistration:name=>({id:'worker-pc1',name:name!}),
        startWorker:async(store,reg,_config,onStart)=>{await store.publish(reg,{timestamp:Date.now(),status:'idle',execution:true});onStart();}
    });
    assert.equal(started.status,0,started.stderr);
    const list=await runCli(root,['admin','worker','list'],{discoverPool});
    assert.equal(list.status,0,list.stderr);assert.match(list.stdout,/PC1.*idle/);
    const manager=await runCli(root,['admin','worker','manager','list'],{discoverPool});
    assert.notEqual(manager.status,0);assert.match(manager.stderr,/Use admin worker list for ordinary workers/);
});
