import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile,readFile} from 'node:fs/promises';
import type {ObservationStore} from '@laoban/session';
import type {ScriptCommandServices} from '@laoban/command-script';

interface Fixture {root:string;config:string;store:ObservationStore}
const {fixture}=require('../test-support/failing-fixture.mjs') as {
    fixture:(t:TestContext,options?:{jestModules?:string[]})=>Promise<Fixture>
};
const {runCli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:readonly string[],overrides?:Partial<ScriptCommandServices>)=>Promise<{code:number;stdout:string;stderr:string}>
};
const {nativeCommandServices}=require('../test-support/commands.cjs') as {
    nativeCommandServices:(output:ScriptCommandServices['output'],error:ScriptCommandServices['error'])=>Pick<ScriptCommandServices,'executors'>
};

interface Producer {profilePartition?:boolean;members:string[];action:{command:string}}
const plan=async(root:string,args:string[]=[],overrides:Partial<ScriptCommandServices>={})=>{
    const r=await runCli(root,['test','--build','--dry-run','--json',...args],overrides);
    assert.equal(r.code,0,r.stderr);
    return (JSON.parse(r.stdout) as {nodes:Producer[]}).nodes.filter(n=>n.profilePartition);
};
const record=async(store:ObservationStore,times:Record<string,number>)=>{
    for(const [module,ms] of Object.entries(times))
        await store.appendProfile({schemaVersion:1,session:'2026-01-01-001-check',instance:module,invocation:'check',script:'test',step:2,
            directory:'modules/'+module,finishedAt:'2026-01-01T00:00:01.000Z',durationNs:ms*1e6,attribution:{project:'fixture',module,component:null}},'modules/'+module);
};
const limits=(groups:Producer[])=>groups.map(g=>[g.members,[...g.action.command.matchAll(/--test-concurrency=(\d+)/g)].map(m=>Number(m[1]))]);

test('profile isolation uses the separate Node limit only for historically slow groups, with native fallback',async t=>{
    const {root,config,store}=await fixture(t);
    const file=join(config,'config.yaml');
    await writeFile(file,'nodeTestConcurrency: 2\nisolatedNodeTestConcurrency: 10\n');
    assert.deepEqual(limits(await plan(root)),[[['a','b','c','d','e','f'],[2]]]);
    await record(store,{a:400,b:500,c:600,d:8000,e:16000,f:40000});
    assert.deepEqual(limits(await plan(root)),[[['f'],[10]],[['e'],[10]],[['a','b','c','d'],[2]]]);
    assert.deepEqual(limits(await plan(root,['-m','^f$'])),[[['f'],[2]]]);
    assert.deepEqual(limits(await plan(root,['-m','^[af]$'])),[[['f'],[10]],[['a'],[2]]]);
    await writeFile(file,'nodeTestConcurrency: 2\n');
    assert.deepEqual(limits(await plan(root)),[[['f'],[2]],[['e'],[2]],[['a','b','c','d'],[2]]]);
    await writeFile(file,'{}\n');
    assert.deepEqual(limits(await plan(root)),[[['f'],[]],[['e'],[]],[['a','b','c','d'],[]]]);
    await writeFile(file,'isolatedNodeTestConcurrency: 10\n');
    assert.deepEqual(limits(await plan(root)),[[['f'],[10]],[['e'],[10]],[['a','b','c','d'],[]]]);
});

test('capacity and dependency-created singletons keep the normal limit; Jest does not get Node flags',async t=>{
    const {root,config,store}=await fixture(t,{jestModules:['d','e','f']});
    await writeFile(join(config,'config.yaml'),'nodeTestConcurrency: 2\nisolatedNodeTestConcurrency: 10\n');
    await record(store,{a:400,b:500,c:40000,d:400,e:500,f:40000});
    const expected=[[['c'],[10]],[['a','b'],[2]],[['f'],[]],[['d','e'],[]]];
    const sorted=(groups:unknown[])=>groups.map(g=>JSON.stringify(g)).sort();
    assert.deepEqual(sorted(limits(await plan(root))),sorted(expected));
    const native=nativeCommandServices(()=>{},()=>{}).executors;
    const executors:ScriptCommandServices['executors']={...native,commandCapacity:(_,r)=>({
        value: !r.command.includes('run test')||[...r.command.matchAll(/--filter "/g)].length<=1
    })};
    const singletonExpected=[[['c'],[10]],[['a'],[2]],[['b'],[2]],[['f'],[]],[['d'],[]],[['e'],[]]];
    assert.deepEqual(sorted(limits(await plan(root,[],{executors}))),sorted(singletonExpected));
    assert.deepEqual(sorted(limits(await plan(root,['--links-order','forward']))),sorted(singletonExpected));
    const bundle=join(config,'typescript.yaml');
    const original=await readFile(bundle,'utf8');
    await writeFile(bundle,original.replace(/profilePartition: \{[^}]*\}/,'profilePartition: {slowFactor: 4, minimumMs: 5000, maxSlowRunners: 0}'));
    const disabled=await plan(root);
    assert.deepEqual(sorted(limits(disabled)),sorted([[['a','b','c'],[2]],[['d','e','f'],[]]]));
});
