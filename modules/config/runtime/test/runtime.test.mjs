import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {availableParallelism} from 'node:os';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
const {parseRuntimeConfig,parseWorkerOverride,loadRuntimeConfig,effectiveWorkers,defaultRuntimeConfig,selectWorkers}=require('../src/index');

test('Haskell runtime config defaults, positive safe integer count, local envelope and strict validation',()=>{
    for(const input of [{},{local:{}}])assert.deepEqual(parseRuntimeConfig(input).value,defaultRuntimeConfig);
    assert.equal(parseRuntimeConfig({local:{workers:6}}).value.local.workers,6);
    for(const input of [null,[],true,'x',{local:null},{local:[]},{workers:3},{local:{worker:2}},{local:{workers:null}},{local:{workers:'2'}},{local:{workers:0}},{local:{workers:-1}},{local:{workers:1.5}},{local:{workers:Infinity}},{local:{workers:Number.MAX_SAFE_INTEGER+1}}])
        assert.ok(parseRuntimeConfig(input).errors,JSON.stringify(input));
});
test('CLI override is validated and wins over valid config, default available logical CPUs',()=>{
    for(const raw of ['','0','-1','1.5','2e3','NaN','9007199254740992',' 2'])assert.ok(parseWorkerOverride(raw).errors,raw);
    assert.equal(parseWorkerOverride('4').value,4);assert.equal(parseWorkerOverride(undefined).value,undefined);
    assert.equal(effectiveWorkers(defaultRuntimeConfig,undefined),availableParallelism());
    assert.equal(effectiveWorkers({local:{workers:3}},undefined),3);
    assert.equal(effectiveWorkers({local:{workers:3}},4),4);
});
test('acquisition reads exactly workspace runtime file, missing safe, bad YAML/read/type fail',async()=>{
    const root=resolve('fixture'),expected=join(root,'.laoban','config.yaml'),calls=[];
    const load=(kind,source)=>loadRuntimeConfig({inspect:async path=>{calls.push(path);return kind;},readBytes:async path=>{calls.push(path);if(source instanceof Error)throw source;return new TextEncoder().encode(source);}},root);
    assert.deepEqual((await load(undefined)).value,defaultRuntimeConfig);assert.deepEqual(calls.splice(0),[expected]);
    assert.equal((await load('file','local:\n  workers: 6\n')).value.local.workers,6);assert.deepEqual(calls.splice(0),[expected,expected]);
    for(const [kind,source] of [['directory',''],['symlink',''],['file','local: ['],['file',''],['file','local: null'],['file',Error('cannot read')]])assert.ok((await load(kind,source)).errors);
});
test('Haskell recording flags default independently, strict boolean and unknown validation',()=>{
    assert.deepEqual(parseRuntimeConfig({session:{plan:true,metadata:false}}).value.session,{metadata:false,plan:true,events:false,result:true});
    for(const session of [null,[],{metadata:'true'},{plan:1},{events:null},{typo:true}])assert.ok(parseRuntimeConfig({session}).errors);
});

test('worker setting reports source even when the explicit count equals CPU default',()=>{
    const cpu=availableParallelism(),explicit=parseRuntimeConfig({local:{workers:cpu}}).value;
    assert.deepEqual(selectWorkers(defaultRuntimeConfig,undefined),{count:cpu,source:'cpu-default'});
    assert.deepEqual(selectWorkers(explicit,undefined),{count:cpu,source:'config'});
    assert.deepEqual(selectWorkers(explicit,cpu),{count:cpu,source:'cli'});
    assert.deepEqual(selectWorkers(parseRuntimeConfig({session:{plan:true}}).value,undefined),{count:cpu,source:'cpu-default'});
});
