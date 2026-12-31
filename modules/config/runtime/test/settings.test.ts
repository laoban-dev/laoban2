import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseRuntimeConfig,defaultRuntimeConfig} from '../src/index';
import {errorsOrThrow,valueOrThrow} from '@laoban/errors';

const parse=(input:unknown)=>parseRuntimeConfig(input,7);

test('all runtime sections compose independently without mutating input or defaults',()=>{
    const input=Object.freeze({
        localWorkers:7,pnpmWorkspaceConcurrency:2,nodeTestConcurrency:3,isolatedNodeTestConcurrency:4,
        patches:Object.freeze({directory:' C:/patches ',gitHistoryDepth:5,scanLimit:6}),
        workers:Object.freeze({dispatch:true,directory:'C:/workers',workingDirectory:'C:/cache',heartbeatMs:1,expiryMs:3,pollMs:2}),
        session:Object.freeze({plan:true}),sessionHistory:Object.freeze({incompleteTimeoutMinutes:2})
    });
    assert.deepEqual(valueOrThrow(parse(input)),{
        local:{workers:7},workerSource:'config',pnpmWorkspaceConcurrency:2,nodeTestConcurrency:3,isolatedNodeTestConcurrency:4,
        patches:{...input.patches},workers:{...input.workers},
        session:{...defaultRuntimeConfig(7).session,plan:true},sessionHistory:{incompleteTimeoutMinutes:2},serve:defaultRuntimeConfig(7).serve
    });
    assert.deepEqual(valueOrThrow(parse({})),defaultRuntimeConfig(7));
    assert.deepEqual(valueOrThrow(parse({local:{workers:7}})),{...defaultRuntimeConfig(7),workerSource:'config'});
    for(const key of ['pnpmWorkspaceConcurrency','nodeTestConcurrency','isolatedNodeTestConcurrency'])
        assert.equal(Object.hasOwn(valueOrThrow(parse({})),key),false);
});

test('runtime preserves first-failing section and groups unknown keys in input order',()=>{
    const invalid:readonly [unknown,readonly string[]][]=[
        [[],['Expected runtime configuration object']],
        [{bad:1,local:null,other:2},['Unknown runtime configuration field: bad','Unknown runtime configuration field: other']],
        [{local:{z:1,a:2},localWorkers:0},['Unknown local configuration field: z','Unknown local configuration field: a']],
        [{local:{workers:1},localWorkers:1,patches:null},['Choose localWorkers or legacy local.workers, not both']],
        [{localWorkers:0,pnpmWorkspaceConcurrency:0},['localWorkers must be a positive safe integer']],
        [{pnpmWorkspaceConcurrency:0,nodeTestConcurrency:0,patches:null},['pnpmWorkspaceConcurrency must be a positive safe integer']],
        [{nodeTestConcurrency:0,isolatedNodeTestConcurrency:0},['nodeTestConcurrency must be a positive safe integer']],
        [{isolatedNodeTestConcurrency:0,patches:null},['isolatedNodeTestConcurrency must be a positive safe integer']],
        [{patches:{z:1,a:2,directory:''},workers:null},['Unknown patches configuration field: z','Unknown patches configuration field: a']],
        [{patches:{directory:'',gitHistoryDepth:0},workers:null},['patches.directory must be a non-empty path']],
        [{patches:{gitHistoryDepth:0,scanLimit:0}},['patches.gitHistoryDepth must be a positive safe integer']],
        [{workers:{z:1,a:2,dispatch:0},session:null},['Unknown workers configuration field: z','Unknown workers configuration field: a']],
        [{workers:{dispatch:0,directory:'',workingDirectory:'',heartbeatMs:0}},['workers.dispatch must be boolean']],
        [{workers:{directory:'',workingDirectory:'',heartbeatMs:0}},['workers.directory must be a non-empty path']],
        [{workers:{workingDirectory:'',heartbeatMs:0}},['workers.workingDirectory must be a non-empty path']],
        [{session:{plan:0,mystery:true},sessionHistory:null},['session.plan must be boolean']],
        [{session:{mystery:true,plan:0},sessionHistory:null},['Unknown session configuration field: mystery']],
        [{sessionHistory:{z:1,a:2,incompleteTimeoutMinutes:0}},['Unknown sessionHistory configuration field: z','Unknown sessionHistory configuration field: a']]
    ];
    for(const [input,expected] of invalid)assert.deepEqual(parse(input),{errors:expected});
});

test('omission differs from an explicitly invalid null or undefined',()=>{
    const cases:readonly [string, (v:unknown)=>unknown][]=[
        ['localWorkers must be a positive safe integer',v=>({localWorkers:v})],
        ['local.workers must be a positive safe integer',v=>({local:{workers:v}})],
        ['pnpmWorkspaceConcurrency must be a positive safe integer',v=>({pnpmWorkspaceConcurrency:v})],
        ['patches.directory must be a non-empty path',v=>({patches:{directory:v}})],
        ['patches.scanLimit must be a positive safe integer',v=>({patches:{scanLimit:v}})],
        ['workers.dispatch must be boolean',v=>({workers:{dispatch:v}})],
        ['workers.directory must be a non-empty path',v=>({workers:{directory:v}})],
        ['workers.pollMs must be a positive timer interval',v=>({workers:{pollMs:v}})],
        ['session.plan must be boolean',v=>({session:{plan:v}})],
        ['sessionHistory.incompleteTimeoutMinutes must be a positive safe integer duration in minutes',v=>({sessionHistory:{incompleteTimeoutMinutes:v}})]
    ];
    for(const [expected,input] of cases)
        for(const v of [null,undefined])assert.deepEqual(errorsOrThrow(parse(input(v))),[expected]);
    assert.deepEqual(errorsOrThrow(parseRuntimeConfig({},0)),['local.workers must be a positive safe integer']);
    assert.equal(valueOrThrow(parseRuntimeConfig({localWorkers:5},0)).local.workers,5);
});

test('worker timer bounds, relationships and explicit absence retain diagnostic precedence',()=>{
    const invalid:readonly [unknown,string][]=[
        [{heartbeatMs:0,expiryMs:0,pollMs:0},'workers.heartbeatMs must be a positive timer interval'],
        [{expiryMs:2147483648,pollMs:0},'workers.expiryMs must be a positive timer interval'],
        [{heartbeatMs:null,pollMs:0},'workers.pollMs must be a positive timer interval'],
        [{heartbeatMs:null,expiryMs:100},'workers.expiryMs must exceed heartbeatMs and pollMs'],
        [{heartbeatMs:2,expiryMs:3,pollMs:3},'workers.expiryMs must exceed heartbeatMs and pollMs'],
        [{heartbeatMs:null,expiryMs:null,pollMs:null},'workers.heartbeatMs must be a positive timer interval']
    ];
    for(const [workers,expected] of invalid)assert.deepEqual(errorsOrThrow(parse({workers})),[expected]);
    assert.equal(valueOrThrow(parse({workers:{heartbeatMs:1,expiryMs:2147483647,pollMs:2147483646}})).workers.expiryMs,2147483647);
});

test('serve defaults, custom ports and invalid settings are explicit',()=>{
    assert.deepEqual(valueOrThrow(parse({})).serve,{port:8090});
    for(const port of [1,65535,8123])assert.deepEqual(valueOrThrow(parse({serve:{port}})).serve,{port});
    for(const port of [0,65536,1.5,'8090',null,undefined])assert.deepEqual(errorsOrThrow(parse({serve:{port}})),['serve.port must be an integer from 1 to 65535']);
    assert.deepEqual(errorsOrThrow(parse({serve:{host:'0.0.0.0'}})),['Unknown serve configuration field: host']);
});
