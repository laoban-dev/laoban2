import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import type {WorkerPoolDiagnostics} from '@laoban/worker';
import type {WorkbenchRequest} from '@laoban/gui';
import {localWorkerStore} from '@laoban/node-worker';
import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
import {runCli} from '../test-support/cli-fixture';

test('serve selects a workspace, reuses version metadata, validates settings and reads fresh Git evidence',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-serve-target-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const project=join(root,'project'),marker=join(project,'.laoban'),child=join(project,'nested');
    await mkdir(marker,{recursive:true});await mkdir(child);
    await writeFile(join(marker,'laoban.yaml'),'name: selected-project\n');
    await writeFile(join(marker,'version.yaml'),'version: 2.3.4\nalpha: 0\nbeta: 0\nrc: 0\n');
    await writeFile(join(marker,'config.yaml'),'serve:\n  port: 8123\n');
    await writeFile(join(child,'module.laoban.yaml'),'invalid module');
    const requests:WorkbenchRequest[]=[];
    const overrides={serveWorkbench:async(request:WorkbenchRequest)=>{requests.push(request);},
        gitSnapshot:async(directory:string)=>{assert.equal(directory,project);return {kind:'unavailable' as const,reason:'no Git'};}};
    const call=(...args:string[])=>runCli(root,['serve','--directory',child,...args],overrides);
    const start=await call('--no-open');
    assert.equal(start.status,0,start.stderr);
    assert.equal(requests[0]!.port,8123);
    assert.equal(requests[0]!.open,false);
    const original=await requests[0]!.overview();
    assert.equal(original.project.kind,'project');
    if(original.project.kind==='project')assert.equal(original.project.identity.name,'selected-project');
    assert.equal(original.git.kind,'unavailable');
    const version=await runCli(child,['version']);
    assert.match(version.stdout,/Project: selected-project — 2\.3\.4/);
    await writeFile(join(marker,'laoban.yaml'),'name: renamed-project\n');
    const updated=await requests[0]!.overview();
    assert.equal(updated.project.kind==='project'&&updated.project.identity.name,'renamed-project');
    assert.equal((await call('--port','8124')).status,0);
    assert.equal(requests[1]!.port,8124);
    assert.equal(requests[1]!.open,true);
    for(const invalid of ['0','65536','1.5','abc'])assert.notEqual((await call('--port',invalid)).status,0);
    assert.equal(requests.length,2);
    await writeFile(join(marker,'config.yaml'),'serve:\n  port: 0\n');
    assert.notEqual((await call()).status,0);
    assert.notEqual((await runCli(root,['serve'],overrides)).status,0);
});

test('serve uses the same configured pool as worker list without creating it or removing expired registrations',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-serve-workers-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const marker=join(root,'.laoban'),share=join(root,'shared');
    await mkdir(marker);
    await writeFile(join(marker,'laoban.yaml'),'name: project\n');
    await writeFile(join(marker,'config.yaml'),'workers:\n  directory: shared\n');
    let request:WorkbenchRequest|undefined;
    const overrides={serveWorkbench:async(r:WorkbenchRequest)=>{request=r;}};
    const started=await runCli(root,['serve','--no-open'],overrides);
    assert.equal(started.status,0,started.stderr);
    assert.ok(request);
    assert.deepEqual((await request.workers.pool()).live,[]);
    await assert.rejects(stat(share),{code:'ENOENT'});
    const store=await localWorkerStore(share,{paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile});
    await store.publish({id:'expired',name:'old'},{timestamp:1,status:'idle',execution:true});
    await store.publish({id:'ready',name:'ready'},{timestamp:Date.now(),status:'idle',execution:true});
    for(let i=0;i<2;i++){
        const observation:WorkerPoolDiagnostics=await request.workers.pool();
        assert.equal(observation.live[0]?.registration.id,'ready');
        assert.equal(observation.expired[0]?.registration.id,'expired');
        assert.equal((await store.workers()).length,2);
    }
    const cli=await runCli(root,['admin','worker','list','--json']);
    assert.equal(cli.status,0,cli.stderr);
    assert.equal(JSON.parse(cli.stdout)[0].registration.id,'ready');
    assert.equal((await store.workers()).length,1);
    await writeFile(join(marker,'config.yaml'),'workers:\n  directory: new-share\n');
    assert.deepEqual((await request.workers.pool()).live,[]);
    await assert.rejects(stat(join(root,'new-share')),{code:'ENOENT'});
});


test('serve reads planned and tagged release notes through the same project and Git services as the release CLI',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-serve-releases-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
    git('init','-q','-b','main');git('config','user.name','Tester');git('config','user.email','test@example.invalid');git('config','commit.gpgSign','false');
    const marker=join(root,'.laoban'),notes=join(root,'docs','releases');
    await mkdir(marker);await mkdir(notes,{recursive:true});
    await writeFile(join(marker,'laoban.yaml'),'name: release-fixture\n');
    await writeFile(join(marker,'version.yaml'),'version: "2.0.0"\nalpha: 0\nbeta: 0\nrc: 0\n');
    await writeFile(join(notes,'1.0.0.md'),'# 1.0.0\n');
    await writeFile(join(notes,'2.0.0.md'),'# 2.0.0\n');
    git('add','.');git('commit','-qm','first release');git('tag','v1.0.0');git('commit','-qm','next change','--allow-empty');
    const before=git('status','--porcelain'),head=git('rev-parse','HEAD');
    let request:WorkbenchRequest|undefined;
    const started=await runCli(root,['serve','--no-open'],{serveWorkbench:async r=>{request=r;}});
    assert.equal(started.status,0,started.stderr);assert.ok(request);
    const changes=await request.releases.changes();
    const cli=await runCli(root,['release','changes','--json']);
    assert.equal(cli.status,0,cli.stderr);assert.deepEqual(changes.comparison,JSON.parse(cli.stdout));
    assert.deepEqual(changes.notes,{kind:'recorded',version:'2.0.0',path:'docs/releases/2.0.0.md',text:'# 2.0.0\n'});
    assert.deepEqual((await request.releases.show('1.0.0')).notes,{kind:'recorded',version:'1.0.0',path:'docs/releases/1.0.0.md',text:'# 1.0.0\n'});
    assert.equal(git('status','--porcelain'),before);assert.equal(git('rev-parse','HEAD'),head);
    await writeFile(join(marker,'version.yaml'),'version: "2.0.1"\nalpha: 0\nbeta: 0\nrc: 0\n');
    assert.deepEqual((await request.releases.changes()).notes,{kind:'missing',version:'2.0.1',path:'docs/releases/2.0.1.md'});
});
