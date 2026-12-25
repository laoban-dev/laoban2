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
