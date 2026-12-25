import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {readFile,writeFile,stat} from 'node:fs/promises';
import {fixture,ok} from '../test-support/failing-fixture.mjs';

test('profile-guided pnpm groups use exact filters, native runner arguments, reports and no new dry-run session',async t=>{
    const {root,config,store,success}=await fixture(t,{changes:async()=>({kind:'all',reason:'fixture'})});
    const plan=async(...args)=>JSON.parse(await success('test','--build','--dry-run','--json',...args));
    const producers=p=>p.nodes.filter(n=>n.profilePartition);
    assert.equal(producers(await plan()).length,1);
    const times={a:400,b:500,c:600,d:800,e:8000,f:40000};
    for(const [module,ms] of Object.entries(times)){
        await store.appendProfile({schemaVersion:1,session:'2026-01-01-001-check',instance:module,invocation:'check',script:'test',step:2,
            directory:'modules/'+module,finishedAt:'2026-01-01T00:00:01.000Z',durationNs:ms*1e6,attribution:{project:'fixture',module,component:null}},'modules/'+module);
    }
    const groups=producers(await plan());
    assert.deepEqual(groups.map(g=>g.members),[['f'],['e'],['a','b','c','d']]);
    for(const group of groups){
        assert.match(group.action.command,/^pnpm --filter/);
        assert.match(group.action.command,/--test-rerun-failures/);
        for(const name of Object.keys(times))
            assert.equal(group.action.command.includes('"./modules/'+name+'"'),group.members.includes(name));
        assert.deepEqual(group.action.reports.map(r=>r.module),group.members);
    }
    assert.equal(producers(await plan('-m','^[ab]$')).length,1);
    await assert.rejects(stat(join(config,'sessions')),{code:'ENOENT'});
    // A corrupt history must not make a runnable command unavailable.
    await writeFile(join(config,'profile','by-module','modules','a.jsonl'),'invalid JSON\n');
    assert.equal(producers(await plan()).length,1);
});

test('real pnpm runs a fast group and two slow producers concurrently and collects each report once', {timeout:45000}, async t=>{
    const {root,config,store,run}=await fixture(t,{changes:async()=>({kind:'all',reason:'fixture'})});
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    await writeFile(join(config,'config.yaml'),'localWorkers: 3\npnpmWorkspaceConcurrency: 2\nnodeTestConcurrency: 1\n');
    for(const [i,module] of ['a','b','c','d','e','f'].entries()){
        const directory=join(root,'modules',module);
        await writeFile(join(directory,'package.json'),JSON.stringify({name:module,private:true,scripts:{test:'node producer.cjs'}}));
        // Only these three packages participate in a rendezvous. It cannot
        // finish if the producer commands execute serially.
        await writeFile(join(directory,'producer.cjs'),`
const fs=require('node:fs'); const path=require('node:path');
const name=${JSON.stringify(module)};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
  fs.writeFileSync('../../ran-'+name,'yes',{flag:'wx'});
  if(['a','e','f'].includes(name)){
    const deadline=Date.now()+15000;
    while(!['a','e','f'].every(n=>fs.existsSync('../../ran-'+n))){
      if(Date.now()>deadline)throw Error('Producer groups did not overlap');
      await wait(20);
    }
  }
  fs.writeFileSync('test-results.json',JSON.stringify({success:true,duration_ms:10,counts:{tests:1,passed:1,failed:0,skipped:0,todo:0,cancelled:0,suites:0}}));
})().catch(e=>{console.error(e);process.exitCode=1;});
`);
        const ms=[400,500,600,800,8000,40000][i];
        await store.appendProfile({schemaVersion:1,session:'2026-01-01-001-check',instance:module,invocation:'check',script:'test',step:2,
            directory:'modules/'+module,finishedAt:'2026-01-01T00:00:01.000Z',durationNs:ms*1e6,attribution:{project:'fixture',module,component:null}},'modules/'+module);
    }
    // Install once, as in a normal developer checkout. Do not race pnpm's
    // automatic first-install logic across the producers.
    const install=spawnSync('pnpm install --offline',{shell:true,cwd:root,encoding:'utf8',timeout:20000});
    assert.equal(install.status,0,install.stderr||install.stdout);
    const result=await run('test','--build','--debug','--focus','scripts');
    assert.equal(result.code,0,result.stdout+'\n'+result.stderr);
    for(const name of ['a','b','c','d','e','f']){
        assert.ok((await stat(join(root,'ran-'+name))).isFile());
        assert.ok((await stat(join(config,'results','modules',name,'test-results.json'))).isFile());
    }
    const statuses=ok(await store.readStatus());
    const modules=statuses.filter(r=>r.script==='test'&&r.step===2&&r.attribution?.module);
    assert.equal(modules.length,6);
    assert.ok(modules.every(r=>r.succeeded&&r.metrics?.tests===1));
    const workspace=statuses.filter(r=>r.script==='test'&&r.step===2&&r.attribution?.module===null);
    assert.equal(workspace.length,3);
    const session=workspace[0].session;
    const profiles=ok(await store.readProfile()).filter(r=>r.session===session&&r.script==='test'&&r.step===2);
    const producers=profiles.filter(r=>r.attribution?.module===null);
    assert.equal(producers.length,3);
    assert.equal(new Set(producers.map(r=>r.workspaceStep)).size,1);
    assert.ok(producers.every(r=>typeof r.startedNs==='number'));
    const start=Math.min(...producers.map(r=>r.startedNs));
    const end=Math.max(...producers.map(r=>r.startedNs+r.durationNs));
    const elapsed=end-start;
    assert.ok(elapsed<producers.reduce((n,r)=>n+r.durationNs,0),'rendezvous proves overlapping work');
    const report=await run('admin','profile','--session',session,'--json');
    assert.equal(report.code,0,report.stderr);
    const rows=JSON.parse(report.stdout).rows;
    const whole=rows.find(r=>r.directory==='.'&&r.script==='test'&&r.step===2);
    assert.equal(whole.samples,1);
    assert.equal(whole.lastNs,elapsed);
    assert.equal(rows.filter(r=>r.directory.startsWith('modules/')&&r.script==='test'&&r.step===2).length,6);
    assert.ok(rows.filter(r=>r.directory.startsWith('modules/')&&r.script==='test'&&r.step===2).every(r=>r.lastNs===10e6&&r.samples===1));
    const metrics=await run('admin','metrics','--session',session,'--script','test','--json');
    assert.equal(metrics.code,0,metrics.stderr);
    assert.equal(JSON.parse(metrics.stdout).rows.find(r=>r.directory==='.'&&r.kind==='execution').durationNs,elapsed);
    const detail=await run('admin','profile','--session',session,'--full','--json');
    assert.equal(detail.code,0,detail.stderr);
    assert.equal(JSON.parse(detail.stdout).records.filter(r=>r.directory==='.'&&r.step===2).length,3);
    const actual=await run('admin','profile','--session',session,'--script','test','--timeline','--json');
    assert.equal(actual.code,0,actual.stderr);
    const timeline=JSON.parse(actual.stdout);
    assert.equal(timeline.durationNs,elapsed);
    assert.equal(timeline.peakConcurrency,3,'actual three-way rendezvous');
    assert.equal(timeline.succeeded,true);
    assert.deepEqual(timeline.groups.map(g=>g.modules.join(',')).sort(),['a,b,c,d','e','f']);
    for(const g of timeline.groups){
        const producer=producers.find(p=>p.instance===g.instance);
        assert.equal(g.startNs,producer.startedNs-start);
        assert.equal(g.finishNs,producer.startedNs+producer.durationNs-start);
    }
});

test('mixed runners remain separate even with profile history; failing selection never expands downstream',async t=>{
    const {store,success,add,plan}=await fixture(t,{jestModules:['d','e','f'],changes:async()=>({kind:'all',reason:'fixture'})});
    for(const [module,ms] of Object.entries({a:100,b:200,c:30000,d:100,e:200,f:25000})){
        await store.appendProfile({schemaVersion:1,session:'2026-01-01-001-check',instance:module,invocation:'check',script:'test',step:2,
            directory:'modules/'+module,finishedAt:'2026-01-01T00:00:01.000Z',durationNs:ms*1e6,attribution:{project:'fixture',module,component:null}},'modules/'+module);
    }
    const p=JSON.parse(await success('test','--build','--dry-run','--json'));
    const groups=p.nodes.filter(n=>n.profilePartition);
    assert.equal(groups.length,4);
    for(const g of groups){
        const node=g.members.every(n=>['a','b','c'].includes(n));
        assert.ok(node||g.members.every(n=>['d','e','f'].includes(n)));
        assert.equal(g.action.command.includes('--test-rerun-failures'),node);
        assert.equal(g.action.command.includes('--outputFile'),!node);
    }
    await add('a','test',false);await add('c','test',false);await add('f','test',false);
    const retry=(await plan('test')).nodes.filter(n=>n.profilePartition);
    assert.deepEqual(retry.flatMap(n=>n.action.validationMembers).sort(),['a','c','f']);
    assert.ok(retry.find(n=>n.members.includes('f')).action.command.includes('--onlyFailures'));
});

test('two module histories suffice to split fast and slow pnpm dry-run commands',async t=>{
    const {store,success}=await fixture(t,{changes:async()=>({kind:'all',reason:'fixture'})});
    const producers=async()=>JSON.parse(await success('test','--dryRun','--json')).nodes.filter(n=>n.profilePartition);
    for(const [module,ms] of Object.entries({a:1830,f:65970})){
        await store.appendProfile({schemaVersion:1,session:'2026-01-01-001-check',instance:module,invocation:'check',script:'test',step:2,
            directory:'modules/'+module,finishedAt:'2026-01-01T00:00:01.000Z',durationNs:ms*1e6,attribution:{project:'fixture',module,component:null}},'modules/'+module);
        if(module==='a')assert.equal((await producers()).length,1);
    }
    const groups=await producers();
    assert.deepEqual(groups.map(g=>g.members),[['f'],['a','b','c','d','e']]);
    assert.match(groups[0].action.command,/--filter "\.\/modules\/f"/);
    assert.ok(!groups[1].action.command.includes('"./modules/f"'));
    assert.deepEqual(groups.flatMap(g=>g.action.reports.map(r=>r.module)).sort(),['a','b','c','d','e','f']);
});

test('profile policy bounds real workspace producers and keeps unisolated slow modules in the normal command',async t=>{
    const {config,store,success}=await fixture(t,{changes:async()=>({kind:'all',reason:'fixture'})});
    const times={a:400,b:500,c:600,d:8000,e:16000,f:40000};
    const names=Object.keys(times);
    for(const [module,ms] of Object.entries(times)){
        await store.appendProfile({schemaVersion:1,session:'2026-01-01-001-check',instance:module,invocation:'check',script:'test',step:2,
            directory:'modules/'+module,finishedAt:'2026-01-01T00:00:01.000Z',durationNs:ms*1e6,attribution:{project:'fixture',module,component:null}},'modules/'+module);
    }
    const bundle=join(config,'typescript.yaml'),original=await readFile(bundle,'utf8');
    const groups=async()=>JSON.parse(await success('test','--build','--dry-run','--json')).nodes.filter(n=>n.profilePartition);
    for(const [limit,expected] of [[undefined,[['f'],['e'],['a','b','c','d']]],[1,[['f'],['a','b','c','d','e']]],[0,[names]],[3,[['f'],['e'],['d'],['a','b','c']]]]){
        const configured=original.replace(/profilePartition: \{[^}]*\}/,`profilePartition: {slowFactor: 4, minimumMs: 5000${limit===undefined?'':', maxSlowRunners: '+limit}}`);
        await writeFile(bundle,configured);
        const actual=await groups();
        assert.deepEqual(actual.map(g=>g.action.validationMembers),expected);
        for(const group of actual){
            assert.deepEqual(group.action.reports.map(r=>r.module),group.action.validationMembers);
            for(const name of names){
                const filter=group.action.command.includes('"./modules/'+name+'"');
                assert.equal(filter,expected.length>1&&group.action.validationMembers.includes(name));
            }
        }
        assert.deepEqual(actual.flatMap(g=>g.action.reports.map(r=>r.module)).sort(),names);
    }
    await assert.rejects(stat(join(config,'sessions')),{code:'ENOENT'});
});
