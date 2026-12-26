import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isErrors,valueOrThrow} from '@laoban/errors';
import {parseRuntimeConfig} from '../src/index';

test('isolated Node concurrency is optional, independent and strictly validated',()=>{
    assert.equal(valueOrThrow(parseRuntimeConfig({},20)).isolatedNodeTestConcurrency,undefined);
    const config=valueOrThrow(parseRuntimeConfig({nodeTestConcurrency:2,isolatedNodeTestConcurrency:10},20));
    assert.equal(config.nodeTestConcurrency,2);
    assert.equal(config.isolatedNodeTestConcurrency,10);
    assert.equal(valueOrThrow(parseRuntimeConfig({isolatedNodeTestConcurrency:1},20)).nodeTestConcurrency,undefined);
    for(const invalid of [null,undefined,0,-1,1.5,Infinity,'10',true,Number.MAX_SAFE_INTEGER+1]){
        const result=parseRuntimeConfig({isolatedNodeTestConcurrency:invalid},20);
        assert.ok(isErrors(result));
        assert.match(result.errors.join(' '),/isolatedNodeTestConcurrency must be a positive safe integer/);
    }
});
