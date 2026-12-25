import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const testFormats=require('@laoban/config-discovery').standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join,win32,extname} from 'node:path';
const {parseRuntimeConfig:parse,parseWorkerOverride,loadRuntimeConfig,effectiveWorkers,defaultRuntimeConfig:defaults,selectWorkers}=require('../src/index');

const cpu=7,defaultRuntimeConfig=defaults(cpu),parseRuntimeConfig=input=>parse(input,cpu);

test('Haskell runtime config defaults, positive safe integer count, local envelope and strict validation',()=>{
    for(const input of [{},{local:{}}])assert.deepEqual(parseRuntimeConfig(input).value,defaultRuntimeConfig);
    assert.equal(parseRuntimeConfig({local:{workers:6}}).value.local.workers,6);
    for(const input of [null,[],true,'x',{local:null},{local:[]},{workers:3},{local:{worker:2}},{local:{workers:null}},{local:{workers:'2'}},{local:{workers:0}},{local:{workers:-1}},{local:{workers:1.5}},{local:{workers:Infinity}},{local:{workers:Number.MAX_SAFE_INTEGER+1}}])
        assert.ok(parseRuntimeConfig(input).errors,JSON.stringify(input));
});
test('CLI override is validated and wins over valid config, default available logical CPUs',()=>{
    for(const raw of ['','0','-1','1.5','2e3','NaN','9007199254740992',' 2'])assert.ok(parseWorkerOverride(raw).errors,raw);
    assert.equal(parseWorkerOverride('4').value,4);assert.equal(parseWorkerOverride(undefined).value,undefined);
    assert.equal(effectiveWorkers(defaultRuntimeConfig,undefined),cpu);
    assert.equal(effectiveWorkers({local:{workers:3}},undefined),3);
    assert.equal(effectiveWorkers({local:{workers:3}},4),4);
});
test('acquisition reads exactly workspace runtime file, missing safe, bad YAML/read/type fail',async()=>{
    const root=resolve('fixture'),expected=join(root,'.laoban','config.yaml'),calls=[];
    const load=(kind,source)=>loadRuntimeConfig({paths:{join,extname},inspect:async path=>{calls.push(path);return kind;},readBytes:async path=>{calls.push(path);if(source instanceof Error)throw source;return new TextEncoder().encode(source);}},root,testFormats,cpu);
    assert.deepEqual((await load(undefined)).value,defaultRuntimeConfig);assert.deepEqual(calls.splice(0),[expected]);
    assert.equal((await load('file','local:\n  workers: 6\n')).value.local.workers,6);assert.deepEqual(calls.splice(0),[expected,expected]);
    for(const [kind,source] of [['directory',''],['symlink',''],['file','local: ['],['file',''],['file','local: null'],['file',Error('cannot read')]])assert.ok((await load(kind,source)).errors);
});
test('Haskell recording flags default independently, strict boolean and unknown validation',()=>{
    assert.deepEqual(parseRuntimeConfig({session:{plan:true,metadata:false}}).value.session,{metadata:false,plan:true,events:false,result:true});
    for(const session of [null,[],{metadata:'true'},{plan:1},{events:null},{typo:true}])assert.ok(parseRuntimeConfig({session}).errors);
});

test('worker setting reports source even when the explicit count equals CPU default',()=>{
    const explicit=parseRuntimeConfig({local:{workers:cpu}}).value;
    assert.deepEqual(selectWorkers(defaultRuntimeConfig,undefined),{count:cpu,source:'cpu-default'});
    assert.deepEqual(selectWorkers(explicit,undefined),{count:cpu,source:'config'});
    assert.deepEqual(selectWorkers(explicit,cpu),{count:cpu,source:'cli'});
    assert.deepEqual(selectWorkers(parseRuntimeConfig({session:{plan:true}}).value,undefined),{count:cpu,source:'cpu-default'});
});

test('machine-local concurrency settings are independently validated, and legacy workers remain compatible',()=>{
    const settings={localWorkers:20,pnpmWorkspaceConcurrency:8,nodeTestConcurrency:2};
    const result=parseRuntimeConfig(settings).value;
    assert.equal(result.local.workers,20);assert.equal(result.workerSource,'config');
    assert.equal(result.pnpmWorkspaceConcurrency,8);assert.equal(result.nodeTestConcurrency,2);
    assert.equal(selectWorkers(result,4).count,4);
    assert.equal(parseRuntimeConfig({local:{workers:3},nodeTestConcurrency:1}).value.nodeTestConcurrency,1);
    assert.equal(parseRuntimeConfig({nodeTestConcurrency:1}).value.pnpmWorkspaceConcurrency,undefined);
    assert.ok(parseRuntimeConfig({local:{workers:3},localWorkers:3}).errors);
    for(const key of Object.keys(settings))for(const invalid of [null,undefined,0,-1,1.5,Infinity,'2',true,Number.MAX_SAFE_INTEGER+1])
        assert.match(parseRuntimeConfig({[key]:invalid}).errors.join(' '),new RegExp(key));
});

test('CPU defaults are supplied by each caller, never acquired by runtime configuration',()=>{
    for(const count of [1,23]){
        assert.equal(defaults(count).local.workers,count);
        assert.equal(parse({},count).value.local.workers,count);
        assert.equal(parse({localWorkers:5},count).value.local.workers,5);
    }
});

test('patch delivery defaults and strict machine-local settings',()=>{
    assert.deepEqual(parseRuntimeConfig({}).value.patches,{gitHistoryDepth:10,scanLimit:20});
    assert.deepEqual(parseRuntimeConfig({patches:{directory:'C:/Users/Phil/Downloads',gitHistoryDepth:20,scanLimit:5}}).value.patches,{directory:'C:/Users/Phil/Downloads',gitHistoryDepth:20,scanLimit:5});
    for(const patches of [null,[],{directory:''},{directory:2},{gitHistoryDepth:0},{gitHistoryDepth:1.5},{gitHistoryDepth:'10'},{scanLimit:0},{scanLimit:1.5},{scanLimit:'20'},{other:true}])
        assert.ok(parseRuntimeConfig({patches}).errors,JSON.stringify(patches));
});

test('runtime configuration uses the injected filesystem path syntax',async()=>{
    const root='C:\\Repo',seen=[];
    const files={paths:win32,inspect:async path=>{seen.push(path);return undefined;}};
    assert.deepEqual((await loadRuntimeConfig(files,root,testFormats,cpu)).value,defaultRuntimeConfig);
    assert.deepEqual(seen,[win32.join(root,'.laoban','config.yaml')]);
});
