import {test} from 'node:test';
import assert from 'node:assert/strict';
import {namedChain,namedWhen} from '../src/named-chain';

test('named chain retains its identity and first matching rule, without running later rules',()=>{
    const evaluate=namedChain<number,string>('example',[
        namedWhen('negative',n=>n<0,()=> 'negative'),
        namedWhen('zero',n=>n===0,()=> 'zero'),
        {name:'must not run',apply:()=>assert.fail('evaluated after match')}
    ]);
    assert.deepEqual(evaluate(0),{chain:'example',rule:'zero',result:'zero'});
});
test('undefined declines; false, zero and null are results',()=>{
    for(const result of [false,0,null]){
        const evaluate=namedChain<string,typeof result>('example',[
            {name:'decline',apply:()=>undefined},
            {name:'match',apply:()=>result}
        ]);
        assert.deepEqual(evaluate('input'),{chain:'example',rule:'match',result});
    }
    assert.equal(namedChain<string,string>('empty',[])('input'),undefined);
});
