import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow,errorsOrThrow} from '@laoban/errors';
import {parseRuntimeConfig as parse} from '../src/index';
const parseRuntimeConfig=(input:unknown)=>parse(input,7);

test('environment worker settings are optional, independent of local scheduler capacity and strictly validated',()=>{
    assert.equal(valueOrThrow(parseRuntimeConfig({})).workers,undefined);
    assert.deepEqual(valueOrThrow(parseRuntimeConfig({localWorkers:9,workers:{directory:'C:/workers'}})).workers,
        {directory:'C:/workers',heartbeatMs:2000,expiryMs:30000,pollMs:500});
    const w={directory:'//server/worker share',workingDirectory:'D:/private',heartbeatMs:100,expiryMs:500,pollMs:25};
    assert.deepEqual(valueOrThrow(parseRuntimeConfig({workers:w})).workers,w);
    const invalid: [unknown,string][]=[
        [null,'Expected workers configuration object'],
        [3,'Expected workers configuration object'],
        [{},'workers.directory must be a non-empty path'],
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

test('dispatch and worker-local preparation are opt-in and validated',()=>{
    const configured=valueOrThrow(parseRuntimeConfig({workers:{directory:'shared',dispatch:true,prepareCommand:'pnpm install'}}));
    assert.equal(configured.workers?.dispatch,true);
    assert.equal(configured.workers?.prepareCommand,'pnpm install');
    assert.deepEqual(errorsOrThrow(parseRuntimeConfig({workers:{directory:'shared',dispatch:'true'}})),['workers.dispatch must be boolean']);
    assert.deepEqual(errorsOrThrow(parseRuntimeConfig({workers:{directory:'shared',prepareCommand:''}})),['workers.prepareCommand must be a non-empty command']);
});
