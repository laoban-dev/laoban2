import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile,stat} from 'node:fs/promises';
import {fixture,ok} from '../test-support/failing-fixture.mjs';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {nativeCommandServices}=require('../test-support/commands.cjs');

test('CLI uses injected executor capacity for actual independent producers, archives and metrics',async t=>{
    const {root,config,store}=await fixture(t,{changes:async()=>({kind:'all',reason:'fixture'})});
    const command='global:node producer.cjs ${validationModuleNames|join(" ")}';
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'fixture',scripts:{
        verify:{description:'Independent workspace verification',script:{command,commandPartition:true,guard:'${hasValidationModules}',
            result:[{scope:'workspace',source:'execution'},{scope:'modules',file:'report.json',clean:{file:'report.json'},
                archive:'.laoban/results/${workspaceModuleOffset}/report.json',extractor:'jq',extract:'{status: .success, metrics: {tests: .tests}, profile: {durationMs: .duration}}'}]}}
    }}));
    await writeFile(join(root,'producer.cjs'),`const fs=require('node:fs');
for(const module of process.argv.slice(2)){
    fs.writeFileSync('ran-'+module,'yes',{flag:'wx'});
    fs.writeFileSync('modules/'+module+'/report.json',JSON.stringify({success:true,tests:1,duration:10}));
}`);
    const native=nativeCommandServices(()=>{},()=>{}).executors;
    const budget='node producer.cjs a b'.length,seen=[];
    const executors={...native,commandCapacity:(executor,request)=>{
        assert.equal(executor,'shell');seen.push(request.command);
        return {value:request.command.length<=budget};
    }};
    const run=(...args)=>runCli(root,args,{executors,changes:async()=>({kind:'all',reason:'fixture'})});
    const dry=await run('verify','--build','--dry-run','--json');
    assert.equal(dry.code,0,dry.stderr);
    const nodes=JSON.parse(dry.stdout).nodes;
    assert.ok(nodes.length>1);
    assert.ok(nodes.every(n=>n.action.command.length<=budget));
    assert.deepEqual(nodes.flatMap(n=>n.action.validationMembers).sort(),['a','b','c','d','e','f']);
    assert.ok(seen.some(c=>c.length>budget));
    await assert.rejects(stat(join(config,'sessions')),{code:'ENOENT'});
    const done=await run('verify','--build');
    assert.equal(done.code,0,done.stderr+'\n'+done.stdout);
    for(const name of ['a','b','c','d','e','f']){
        assert.ok((await stat(join(root,'ran-'+name))).isFile());
        assert.ok((await stat(join(config,'results','modules',name,'report.json'))).isFile());
    }
    const statuses=ok(await store.readStatus()).filter(r=>r.script==='verify');
    const modules=statuses.filter(r=>r.attribution?.module);
    assert.equal(modules.length,6);
    assert.ok(modules.every(r=>r.succeeded&&r.metrics.tests===1));
    const producers=statuses.filter(r=>r.attribution?.module===null);
    assert.equal(producers.length,nodes.length);
    const profiles=ok(await store.readProfile()).filter(r=>r.script==='verify'&&r.attribution?.module===null);
    assert.equal(profiles.length,nodes.length);
    assert.equal(new Set(profiles.map(r=>r.workspaceStep)).size,1);
    const elapsed=Math.max(...profiles.map(r=>r.startedNs+r.durationNs))-Math.min(...profiles.map(r=>r.startedNs));
    const metrics=await run('admin','metrics','--session',producers[0].session,'--script','verify','--json');
    assert.equal(metrics.code,0,metrics.stderr);
    assert.equal(JSON.parse(metrics.stdout).rows.find(r=>r.directory==='.'&&r.kind==='execution').durationNs,elapsed);
});

test('real ordered workspace producers obey links in both directions, close build selection and preserve exact failure retries',async t=>{
    const {root,config,store}=await fixture(t,{changes:async()=>({kind:'all',reason:'fixture'})});
    const scripts=Object.fromEntries([['forward',true],['reverse','reverse']].map(([direction,linksOrder])=>[direction,{
        description:'Ordered workspace producer',commandPartition:true,linksOrder,
        script:{command:'global:node ordered.cjs '+direction+' ${validationModuleNames|join(" ")}',guard:'${hasValidationModules}',
            result:[{scope:'workspace',source:'execution'},{scope:'modules',file:'report.json',clean:{file:'report.json'},
                archive:'.laoban/results/${workspaceModuleOffset}/report.json',extractor:'jq',extract:'{status: .success, metrics: {tests: .tests}, profile: {durationMs: .duration}}'}]}
    }]));
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'fixture',scripts}));
    await writeFile(join(root,'ordered.cjs'),`const fs=require('node:fs');
const [direction,...names]=process.argv.slice(2);
const prereqs=direction==='forward'?{b:'a',c:'b',d:'c'}:{a:'b',b:'c',c:'d'};
for(const name of names){
    if(prereqs[name]&&!fs.existsSync(direction+'-'+prereqs[name]))throw Error('Missing prerequisite for '+name);
    fs.writeFileSync(direction+'-'+name,'yes',{flag:'wx'});
    fs.writeFileSync('modules/'+name+'/report.json',JSON.stringify({success:true,tests:1,duration:10}));
}`);
    const native=nativeCommandServices(()=>{},()=>{}).executors;
    const executors={...native,commandCapacity:(_,request)=>({value:request.command.split(' ').length<=5})};
    const run=(...args)=>runCli(root,args,{executors,changes:async()=>({kind:'all',reason:'fixture'})});
    const dry=async(...args)=>{
        const result=await run(...args,'--dry-run','--json');assert.equal(result.code,0,result.stderr);return JSON.parse(result.stdout);
    };
    const members=plan=>plan.nodes.flatMap(n=>n.action.validationMembers??[]).sort();
    for(const [direction,selected] of [['forward','d'],['reverse','a']]){
        const plan=await dry(direction,'--build','-m','^'+selected+'$');
        assert.deepEqual(members(plan),['a','b','c','d']);
        const all=await dry(direction,'--build');
        assert.deepEqual(members(all),['a','b','c','d','e','f']);
        assert.ok(all.nodes.every(n=>n.action.command.split(' ').length<=5));
        const result=await run(direction,'--build');
        assert.equal(result.code,0,result.stderr+'\n'+result.stdout);
        const records=ok(await store.readStatus()).filter(r=>r.script===direction&&r.attribution?.module);
        assert.equal(records.length,6);
        assert.ok(records.every(r=>r.succeeded&&r.metrics.tests===1));
        const profiles=ok(await store.readProfile()).filter(r=>r.script===direction&&r.attribution?.module===null);
        assert.equal(profiles.length,all.nodes.length);
        assert.equal(new Set(profiles.map(r=>r.workspaceStep)).size,1);
        const elapsed=Math.max(...profiles.map(r=>r.startedNs+r.durationNs))-Math.min(...profiles.map(r=>r.startedNs));
        const metrics=await run('admin','metrics','--session',records[0].session,'--script',direction,'--json');
        assert.equal(metrics.code,0,metrics.stderr);
        assert.equal(JSON.parse(metrics.stdout).rows.find(r=>r.directory==='.'&&r.kind==='execution').durationNs,elapsed);
        for(const name of ['a','b','c','d','e','f']){
            assert.ok((await stat(join(root,direction+'-'+name))).isFile());
            assert.ok((await stat(join(config,'results','modules',name,'report.json'))).isFile());
        }
        // Retry only the two failed endpoints, preserving their transitive ordering.
        // The fixture clock is 2026; ensure retry records are newer than real runs.
        // Status writers use finishedAt, so a fresh future timestamp is required.
        const future='2099-01-01T00:00:00.000Z';
        for(const name of ['a','d'])await store.appendStatus({schemaVersion:1,session:'2099-01-01-003-check',instance:direction+'-'+name,invocation:direction,script:direction,step:1,
            directory:'modules/'+name,finishedAt:future,succeeded:false,exitCode:1,errors:['failure'],warnings:[],attribution:{project:'fixture',module:name,component:null}},'modules/'+name);
        const retry=await dry(direction,'--failing');
        assert.deepEqual(members(retry),['a','d']);
        const a=retry.nodes.find(n=>n.members.includes('a')),d=retry.nodes.find(n=>n.members.includes('d'));
        assert.ok(retry.edges.some(e=>e.from===(direction==='forward'?d:a).id&&e.to===(direction==='forward'?a:d).id));
    }
    assert.deepEqual(members(await dry('forward','--build','-m','^a$','--links-order','reverse')),['a','b','c','d']);
    assert.deepEqual(members(await dry('reverse','--build','-m','^a$','--links-order','none')),['a']);
});
