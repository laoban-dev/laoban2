import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseRuntimeConfig as parse} from '../src/index';
const parseRuntimeConfig=(input:unknown)=>parse(input,7);

test('environment worker settings are optional, independent of local scheduler capacity and strictly validated',()=>{
    assert.equal(parseRuntimeConfig({}).value.workers,undefined);
    assert.deepEqual(parseRuntimeConfig({localWorkers:9,workers:{directory:'C:/workers'}}).value.workers,
        {directory:'C:/workers',heartbeatMs:2000,expiryMs:30000,pollMs:500});
    const w={directory:'//server/worker share',workingDirectory:'D:/private',heartbeatMs:100,expiryMs:500,pollMs:25};
    assert.deepEqual(parseRuntimeConfig({workers:w}).value.workers,w);
    for(const workers of [null,3,{}, {directory:''},{directory:'x',workingDirectory:3},{directory:'x',other:1},
        {directory:'x',heartbeatMs:null},{directory:'x',pollMs:0},{directory:'x',expiryMs:100},{directory:'x',pollMs:40000}])
        assert.ok(parseRuntimeConfig({workers}).errors,JSON.stringify(workers));
});
