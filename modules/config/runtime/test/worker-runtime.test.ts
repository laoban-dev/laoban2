import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow,isErrors} from '@laoban/errors';
import {parseRuntimeConfig as parse} from '../src/index';
const parseRuntimeConfig=(input:unknown)=>parse(input,7);
const parsedValue=(input:unknown)=>valueOrThrow(parseRuntimeConfig(input));

test('environment worker settings are optional, independent of local scheduler capacity and strictly validated',()=>{
    assert.equal(parsedValue({}).workers,undefined);
    assert.deepEqual(parsedValue({localWorkers:9,workers:{directory:'C:/workers'}}).workers,
        {directory:'C:/workers',heartbeatMs:2000,expiryMs:30000,pollMs:500});
    const w={directory:'//server/worker share',workingDirectory:'D:/private',heartbeatMs:100,expiryMs:500,pollMs:25};
    assert.deepEqual(parsedValue({workers:w}).workers,w);
    for(const workers of [null,3,{}, {directory:''},{directory:'x',workingDirectory:3},{directory:'x',other:1},
        {directory:'x',heartbeatMs:null},{directory:'x',pollMs:0},{directory:'x',expiryMs:100},{directory:'x',pollMs:40000}])
        assert.ok(isErrors(parseRuntimeConfig({workers})),JSON.stringify(workers));
});
