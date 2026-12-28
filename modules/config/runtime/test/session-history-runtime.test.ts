import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow,isErrors} from '@laoban/errors';
import {defaultRuntimeConfig,parseRuntimeConfig} from '../src';

test('machine-local incomplete-session timeout defaults to one day, separate from recording switches',()=>{
    assert.equal(defaultRuntimeConfig(4).sessionHistory.incompleteTimeoutMinutes,1440);
    assert.deepEqual(valueOrThrow(parseRuntimeConfig({},4)),defaultRuntimeConfig(4));
    const result=valueOrThrow(parseRuntimeConfig({session:{result:false},sessionHistory:{incompleteTimeoutMinutes:30}},4));
    assert.equal(result.session.result,false);assert.equal(result.sessionHistory.incompleteTimeoutMinutes,30);
    for(const invalid of [null,[],false,{other:1},{incompleteTimeoutMinutes:null},{incompleteTimeoutMinutes:0},
        {incompleteTimeoutMinutes:-1},{incompleteTimeoutMinutes:1.5},{incompleteTimeoutMinutes:'30'},
        {incompleteTimeoutMinutes:Infinity},{incompleteTimeoutMinutes:Number.MAX_SAFE_INTEGER}]){
        const result=parseRuntimeConfig({sessionHistory:invalid},4);
        assert.ok(isErrors(result));assert.match(result.errors.join(' '),/sessionHistory/);
    }
});
