import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {identityQuery,composeQueries,compileStreamQuery,collectQuery,singleResult,query,queryStream,compareJson}=require('../src/index');
const {value,errors,valueOrThrow:ok}=require('@laoban/errors');
const inputs=[null,false,true,0,-2,3,'','str',[],[0,1,2],[false,null],{}, {a:1,b:2}, {a:[1,2],b:null}];
const filters=['.','empty','., .','[.]','0','type','select(.)','length','.a','.[]','(. // 2)','[.[]]','{value:.}'].map(s=>ok(compileStreamQuery(s)));
test('Kleisli identity and associativity for successful, empty and failed streams (exhaustive fixture product)',()=>{
    let checked=0;
    for(const x of inputs)for(const f of filters){
        assert.deepEqual(composeQueries(identityQuery,f)(x),f(x));
        assert.deepEqual(composeQueries(f,identityQuery)(x),f(x));
        // Errors are accumulated in encounter order per stage. Associativity
        // with all successful streams (including zero/many results) is exact;
        // with failures, both forms must fail, not manufacture partial results.
        for(const g of filters)for(const h of filters){
            const left=composeQueries(composeQueries(f,g),h)(x),right=composeQueries(f,composeQueries(g,h))(x);
            if('errors' in left||'errors' in right){assert.ok('errors' in left&&'errors' in right);}
            else assert.deepEqual(left,right);
            checked++;
        }
    }
    assert.equal(checked,inputs.length*filters.length**3);
});
test('query composition preserves ordered warnings and short-circuits a failed input',()=>{
    const f=x=>({...value([x,x]),warnings:['f']});
    const g=x=>({...value([x]),warnings:['g']});
    const h=x=>({...value([x]),warnings:['h']});
    // Value streams compose; warning order reflects traversal stages.
    assert.deepEqual(composeQueries(f,g)(1),{value:[1,1],warnings:['f','g','g']});
    assert.deepEqual(composeQueries(composeQueries(f,g),h)(1),{value:[1,1],warnings:['f','g','g','h','h']});
    assert.deepEqual(composeQueries(f,composeQueries(g,h))(1),{value:[1,1],warnings:['f','g','h','g','h']});
    let calls=0;
    assert.deepEqual(composeQueries(()=>({...errors('bad'),warnings:['notice']}),x=>{calls++;return value([x])})(null),{errors:['bad'],warnings:['notice']});
    assert.equal(calls,0);
    assert.deepEqual(composeQueries(()=>value([]),x=>{calls++;return value([x])})(null),{value:[]});assert.equal(calls,0);
});
test('stream and explicit array collection laws; map fusion for total filters',()=>{
    const arrays=[[],[1],[1,2,3],[-2,0,1,2,5]];
    for(const xs of arrays){
        assert.deepEqual(ok(singleResult(collectQuery(ok(compileStreamQuery('.[]'))))(xs)),xs);
        assert.deepEqual(ok(query('map(.)',xs)),xs);
        assert.deepEqual(ok(query('map(.+1) | map(.*2)',xs)),ok(query('map((.+1)*2)',xs)));
        assert.deepEqual(ok(query('map(select(.>0))',xs)),xs.filter(x=>x>0));
        assert.deepEqual(ok(queryStream('.[] | .+1',xs)),xs.map(x=>x+1));
    }
});
test('object entry round-trip, shallow merge monoid and intentional right bias across varied dictionaries',()=>{
    const objects=[{}, {a:1},{a:null,b:false},{b:3,z:{v:1}}, {x:[1,2]},JSON.parse('{"__proto__":1,"constructor":2}')];
    for(const a of objects){
        assert.deepEqual(ok(query('to_entries | from_entries',a)),a);
        assert.deepEqual(ok(query('.+{}',a)),a);assert.deepEqual(ok(query('{}+.',a)),a);
        for(const b of objects)for(const c of objects){
            const input={a,b,c};
            assert.deepEqual(ok(query('(.a+.b)+.c',input)),ok(query('.a+(.b+.c)',input)));
        }
    }
    assert.notDeepEqual(ok(query('.a+.b',{a:{k:1},b:{k:2}})),ok(query('.b+.a',{a:{k:1},b:{k:2}})));
});
test('JSON comparison reflexivity, antisymmetry and transitivity including structural equality',()=>{
    const values=[...inputs,{b:2,a:1},'😀','\ue000',[1,2],[1,2,0]];
    for(const a of values){
        assert.equal(compareJson(a,a),0);
        for(const b of values){
            assert.equal(Math.sign(compareJson(a,b))+Math.sign(compareJson(b,a)),0);
            for(const c of values)if(compareJson(a,b)<=0&&compareJson(b,c)<=0)assert.ok(compareJson(a,c)<=0);
        }
    }
    assert.equal(compareJson({a:1,b:2},{b:2,a:1}),0);
});
