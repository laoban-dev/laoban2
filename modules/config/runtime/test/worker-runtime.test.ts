import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow,errorsOrThrow} from '@laoban/errors';
import {parseRuntimeConfig as parse,defaultEnvironmentWorkerSettings,defaultRuntimeConfig} from '../src/index';
const parseRuntimeConfig=(input:unknown)=>parse(input,7);

test('environment worker settings are optional, independent of local scheduler capacity and strictly validated',()=>{
    assert.deepEqual(valueOrThrow(parseRuntimeConfig({})).workers,defaultEnvironmentWorkerSettings);
    assert.deepEqual(valueOrThrow(parseRuntimeConfig({workers:{}})).workers,defaultEnvironmentWorkerSettings);
    assert.deepEqual(defaultRuntimeConfig(7).workers,defaultEnvironmentWorkerSettings);
    assert.deepEqual(valueOrThrow(parseRuntimeConfig({localWorkers:9,workers:{directory:'C:/workers'}})).workers,
        {directory:'C:/workers',dispatch:false,heartbeatMs:2000,expiryMs:30000,pollMs:500});
    const w={directory:'//server/worker share',dispatch:false,workingDirectory:'D:/private',heartbeatMs:100,expiryMs:500,pollMs:25};
    assert.deepEqual(valueOrThrow(parseRuntimeConfig({workers:w})).workers,w);
    const invalid: [unknown,string][]=[
        [null,'Expected workers configuration object'],
        [3,'Expected workers configuration object'],
        [{directory:null},'workers.directory must be a non-empty path'],
        [{directory:''},'workers.directory must be a non-empty path'],
        [{directory:'x',workingDirectory:3},'workers.workingDirectory must be a non-empty path'],
        [{directory:'x',other:1},'Unknown workers configuration field: other'],
        [{directory:'x',heartbeatMs:null},'workers.heartbeatMs must be a positive timer interval'],
        [{directory:'x',pollMs:0},'workers.pollMs must be a positive timer interval'],
        [{directory:'x',expiryMs:100},'workers.expiryMs must exceed heartbeatMs and pollMs'],
        [{directory:'x',pollMs:40000},'workers.expiryMs must exceed heartbeatMs and pollMs']
    ];
    for(const [workers,expected] of invalid)
        assert.deepEqual(errorsOrThrow(parseRuntimeConfig({workers})),[expected],JSON.stringify(workers));
});

test('dispatch is opt-in; worker-specific preparation is not runtime configuration',()=>{
    const configured=valueOrThrow(parseRuntimeConfig({workers:{directory:'shared',dispatch:true}}));
    assert.equal(configured.workers.dispatch,true);
    assert.deepEqual(valueOrThrow(parseRuntimeConfig({workers:{dispatch:true}})).workers,{...defaultEnvironmentWorkerSettings,dispatch:true});
    assert.deepEqual(errorsOrThrow(parseRuntimeConfig({workers:{directory:'shared',dispatch:'true'}})),['workers.dispatch must be boolean']);
    assert.deepEqual(errorsOrThrow(parseRuntimeConfig({workers:{directory:'shared',prepareCommand:'pnpm install'}})),['Unknown workers configuration field: prepareCommand']);
});
