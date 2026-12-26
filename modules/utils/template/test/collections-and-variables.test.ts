import {errorsOrThrow} from '@laoban/errors';
import type {JsonValue} from '../src/index';
import {compileValueTemplate,compileTextTemplate,defaultFunctions} from '../src/index';
import {valueOrThrow as ok} from '@laoban/errors';
import {test} from 'node:test';
import assert from 'node:assert/strict';


const run=(source: string,d: JsonValue={},functions=defaultFunctions)=>ok(ok(compileValueTemplate(source,functions))(d));
const marker=(s: string)=>'$'+'{'+s+'}';
test('map preserves native types and order, supports objects, outer dictionary and local index; join is explicit',()=>{
    const xs=[false,0,null,'',{},['x']];
    assert.deepEqual(run(marker("xs|map('${item}')"),{xs}),xs);
    assert.deepEqual(run(marker("xs|map('${index}:${prefix}:${item.name}')"),{prefix:'P',item:'outer',index:99,xs:[{name:'a'},{name:'b'}]}),['0:P:a','1:P:b']);
    assert.equal(run(marker("xs|map('${item.name|toUpperCase}')|join(', ')"),{xs:[{name:'a'},{name:'b'}]}),'A, B');
    assert.equal(run(marker("xs|join('|')"),{xs}),'false|0|null||{}|["x"]');
    assert.deepEqual(run(marker("xs|map('${item}')"),{xs:[]}),[]);
    assert.equal(run(marker("xs|map('${item}')|join(',')"),{xs:[]}),'');
});
test('nested map uses lexical item/index and restores the outer scope',()=>{
    const expr=marker("xs|map('${index}:${item|map(\"${item}\")|join(\",\")}:${index}')");
    assert.deepEqual(run(expr,{xs:[[1,2],[3]]}),['0:1,2:0','1:3:1']);
});
test('collection functions reject wrong arity and types and accumulate missing items',()=>{
    for(const expr of ['xs|map()','xs|map(1)','xs|join()','xs|join(false)','xs|map("x","y")','xs|map("${item|unknown}")'])
        assert.ok(errorsOrThrow(compileValueTemplate(marker(expr))),expr);
    // Explicit undefined exercises the JavaScript runtime boundary of the JSON API.
    for(const input of [undefined,null,1,'value',{}]){
        for(const expr of ["xs|map('${item}')","xs|join(',')"])assert.ok(errorsOrThrow(ok(compileValueTemplate(marker(expr)))({xs:input} as unknown as JsonValue)),expr);
    }
    const result=ok(compileValueTemplate(marker("xs|map('${item.x}')")))({xs:[{}, {x:1}, {}]});
    assert.deepEqual(errorsOrThrow(result),['Missing map value at index 0','Missing map value at index 2']);
});
test('map binds custom functions once and accumulates runtime warnings and errors',()=>{
    let binds=0;
    const f=new Map(defaultFunctions);
    f.set('observe',()=>{binds++;return {warnings:['bound'],value:(_d,v)=>v===0?{errors:['zero'],warnings:['zero-warning']}:{value:v,warnings:['value:'+v]}}});
    const compiled=compileValueTemplate(marker("xs|map('${item|observe}')"),f);
    assert.deepEqual(compiled.warnings,['bound']);assert.equal(binds,1);
    assert.deepEqual(ok(compiled)({xs:[1,2]}),{value:[1,2],warnings:['value:1','value:2']});
    assert.deepEqual(ok(compiled)({xs:[0,2,0]}),{errors:['zero','zero'],warnings:['zero-warning','value:2','zero-warning']});
    assert.equal(binds,1);
});
test('calculated variables are lazy, typed, forward-referencing and scoped to the given dictionary',()=>{
    const variables={
        command:'prefix ${joined}',joined:"${mapped|join(',')}",mapped:"${xs|map('${item|toUpperCase}')}",
        native:'${obj}',literal:[1,2],missing:'${absent}',bad:'${x|unknown}',option:'${enabled ? "yes" : bad}'
    };
    const d={variables,xs:['a','b'],obj:{x:false},enabled:true};
    const evaluate=ok(compileValueTemplate('${command}'));
    assert.equal(ok(evaluate(d)),'prefix A,B');
    assert.equal(ok(evaluate({...d,xs:['z']})),'prefix Z');
    assert.deepEqual(run('${mapped}',d),['A','B']);
    assert.equal(run('${native.x}',d),false);
    assert.equal(run('${literal.1}',d),2);
    assert.equal(run('${option}',d),'yes');
    assert.equal(run('${absent|defaultFrom(joined)}',d),'A,B');
    assert.equal(run('${missing|default("fallback")}',d),'fallback');
    assert.ok(errorsOrThrow(ok(compileTextTemplate('${missing}'))(d)));
    assert.ok(errorsOrThrow(ok(compileValueTemplate('${bad}'))(d)));
    assert.equal(run('${command}',{...d,command:false}),false);
    assert.equal(run('${command}',{...d,command:null}),null);
    assert.equal(run('${constructor}',{variables:{}}),undefined);
});
test('calculated variables detect direct, indirect, defaultFrom and mapped cycles, without touching unused definitions',()=>{
    const cases: [JsonValue, string][] = [
        [{a:'${a}'},'Variable a: Calculated variable cycle: a -> a'],
        [{a:'${b}',b:'${a}'},'Variable a: Variable b: Calculated variable cycle: a -> b -> a'],
        [{a:'${absent|defaultFrom(a)}'},'Variable a: Calculated variable cycle: a -> a'],
        [{a:"${xs|map('${a}')}"},'Variable a: Calculated variable cycle: a -> a']
    ];
    for(const [variables,expected] of cases){
        const d={variables,xs:[1]};
        assert.equal(run("${true ? 'ok' : a}",d),'ok');
        assert.deepEqual(errorsOrThrow(ok(compileValueTemplate('${a}'))(d)),[expected]);
    }
});
test('calculated definitions compile once per evaluation but use each map item and preserve warnings',()=>{
    let bound=0;
    const functions=new Map(defaultFunctions);
    functions.set('observe',()=>{bound++;return {warnings:['bind'],value:(_d,v)=>({value:v,warnings:['value:'+v]})}});
    const evaluate=ok(compileValueTemplate(marker("xs|map('${derived}')"),functions));
    const variables={derived:'${item|observe}'};
    const result=evaluate({xs:[1,2],variables});
    assert.deepEqual(ok(result),[1,2]);assert.equal(bound,1);
    assert.deepEqual(result.warnings,['bind','value:1','value:2']);
    assert.deepEqual(ok(evaluate({xs:[3],variables})),[3]);assert.equal(bound,2);
});
test('portable shell arguments reject shell expansion or command delimiters; requireMatch is generic',()=>{
    for(const x of ['','a b','./modules/@scope/pkg','a-b_1'])assert.equal(run('${x|shellArg}',{x}),'"'+x+'"');
    for(const x of ['a&b','a%b','a!b','a"b','a\nb','a\n','a\r','a$b','a`b','a\\','a;b','a|b','a*',null,1])
        assert.ok(errorsOrThrow(ok(compileValueTemplate('${x|shellArg}'))({x})),JSON.stringify(x));
    assert.equal(run('${x|requireMatch("^[a-z]+$")}',{x:'abc'}),'abc');
    assert.ok(errorsOrThrow(ok(compileValueTemplate('${x|requireMatch("^[a-z]+$")}'))({x:'abc1'})));
    assert.ok(errorsOrThrow(compileValueTemplate('${x|requireMatch("[")}')));
});

test('map identity and composition; mapping distributes over concatenation',()=>{
    const lists=[[],['a'],['a','B'],['','x'],[null,false,0,{},[1]]];
    for(const xs of lists){
        assert.deepEqual(run(marker("xs|map('${item}')"),{xs}),xs);
        const composed=run(marker("xs|map('${item|toUpperCase|toLowerCase}')"),{xs});
        assert.deepEqual(run(marker("xs|map('${item|toUpperCase}')|map('${item|toLowerCase}')"),{xs}),composed);
        for(const ys of lists){
            const map=(xs: JsonValue[])=>{const result = run(marker("xs|map('${item|toUpperCase}')"),{xs}); assert.ok(Array.isArray(result)); return result;};
            assert.deepEqual(map([...xs,...ys]),[...map(xs),...map(ys)]);
        }
    }
});

test('equals is a strict primitive predicate suitable for calculated variables and lazy branches',()=>{
    const values=[undefined,null,false,true,0,1,'0','1','failing','make','build',{},[]];
    for(const expected of [null,false,true,0,1,'0','1','failing','make','build']){
        const expr=marker('x|equals('+JSON.stringify(expected)+')');
        const evaluate=ok(compileValueTemplate(expr));
        for(const x of values)assert.equal(ok(evaluate(x===undefined?{}:{x})),x===expected);
    }
    assert.equal(run(marker('options.mode|equals("failing") ? " --onlyFailures" : ""'),{options:{mode:'failing'}}),' --onlyFailures');
    assert.equal(run(marker('options.mode|equals("failing") ? " --onlyFailures" : ""'),{options:{mode:'build'}}),'');
    for(const expr of ['x|equals()','x|equals(1,2)'])assert.ok(errorsOrThrow(compileValueTemplate(marker(expr))));
});

test('filter retains the original native items in order, including false, zero and null',()=>{
    const xs=[false,0,null,'',{},['x']];
    const input={xs};
    const all=run(marker("xs|filter('${true}')"),input);
    assert.deepEqual(all,xs);
    assert.notEqual(all,xs);
    assert.ok(Array.isArray(all));
    assert.equal(all[4],xs[4]);assert.equal(all[5],xs[5]);
    assert.deepEqual(run(marker("xs|filter('${false}')"),input),[]);
    assert.deepEqual(run(marker("xs|filter('${true}')"),{xs:[]}),[]);
    assert.deepEqual(run(marker("xs|filter('${item|equals(false)}')"),input),[false]);
    assert.deepEqual(input,{xs:[false,0,null,'',{},['x']]});
});

test('filter composes with map and join for module selections using strict boolean defaults',()=>{
    const xs=[{name:'a'},{name:'b',test:false},{name:'c',test:true},{name:'d',test:false}];
    const predicate="xs|filter('${item.test|default(true)}')";
    assert.deepEqual(run(marker(predicate),{xs}),[xs[0],xs[2]]);
    assert.equal(run(marker(predicate+"|map('--filter ${item.name}')|join(' ')"),{xs}),'--filter a --filter c');
    assert.deepEqual(run(marker("xs|filter('${enabled ? item.test|default(true) : false}')"),{xs,enabled:false}),[]);
    assert.deepEqual(run(marker("xs|filter('${index|equals(2)}')"),{xs,index:99,item:'outer'}),[xs[2]]);
});

test('nested filter and map preserve lexical item/index and restore the outer scope',()=>{
    const expr=marker("xs|map('${index}:${item|filter(\"${index|equals(0)}\")|join(\",\")}:${index}')");
    assert.deepEqual(run(expr,{xs:[[1,2],[3,4]],index:99,item:'outside'}),['0:1:0','1:3:1']);
    const nested=marker("xs|filter('${matching.0|equals(1)}')");
    const variables={matching:"${item|filter('${item|equals(1)}')}"};
    assert.deepEqual(run(nested,{xs:[[1,2],[3],[2,1]],variables}),[[1,2],[2,1]]);
});

test('filter rejects invalid arguments, non-arrays and every missing or non-boolean predicate',()=>{
    for(const expr of ['xs|filter()','xs|filter(1)','xs|filter(true)','xs|filter("a","b")','xs|filter("${item|unknown}")'])
        assert.ok(errorsOrThrow(compileValueTemplate(marker(expr))),expr);
    const filter=ok(compileValueTemplate(marker("xs|filter('${item.keep}')")));
    // Explicit undefined exercises the JavaScript runtime boundary of the JSON API.
    for(const xs of [undefined,null,1,'value',{}])assert.deepEqual(errorsOrThrow(filter({xs} as unknown as JsonValue)),['filter expects an array']);
    const invalid=[{}, {keep:true}, {keep:null}, {keep:'false'}, {keep:0},{keep:false},{keep:{}},{keep:[]}];
    assert.deepEqual(errorsOrThrow(filter({xs:invalid})),[0,2,3,4,6,7].map(i=>'Filter predicate at index '+i+' must return a boolean'));
});

test('filter binds an injected predicate once and retains warnings from excluded items and errors',()=>{
    let binds=0;
    const functions=new Map(defaultFunctions);
    functions.set('observe',()=>{binds++;return {warnings:['bound'],value:(_d,v)=>v===0?{errors:['zero'],warnings:['zero-warning']}:{value:v===1,warnings:['value:'+v]}}});
    const compiled=compileValueTemplate(marker("xs|filter('${item|observe}')"),functions);
    assert.deepEqual(compiled.warnings,['bound']);assert.equal(binds,1);
    assert.deepEqual(ok(compiled)({xs:[1,2,1]}),{value:[1,1],warnings:['value:1','value:2','value:1']});
    assert.deepEqual(ok(compiled)({xs:[0,2,0]}),{errors:['zero','zero'],warnings:['zero-warning','value:2','zero-warning']});
    assert.equal(binds,1);
});

test('calculated filter predicates are evaluated in each item scope; cycles fail explicitly',()=>{
    let binds=0;
    const functions=new Map(defaultFunctions);
    functions.set('observe',()=>{binds++;return {warnings:['bind'],value:(_d,v)=>({value:v===1,warnings:['value:'+v]})}});
    const evaluate=ok(compileValueTemplate(marker("xs|filter('${predicate}')"),functions));
    const variables={predicate:'${item|observe}'};
    assert.deepEqual(evaluate({xs:[1,2,1],variables}),{value:[1,1],warnings:['bind','value:1','value:2','value:1']});
    assert.equal(binds,1);
    assert.deepEqual(ok(evaluate({xs:[2,1],variables})),[1]);assert.equal(binds,2);
    const cyclic={xs:[1],variables:{a:"${xs|filter('${a}')}"}};
    assert.deepEqual(errorsOrThrow(ok(compileValueTemplate('${a}'))(cyclic)),['Variable a: Calculated variable cycle: a -> a']);
});

test('filter identity, idempotence and distribution over concatenation for item predicates',()=>{
    const lists=[[],[true],[false,true],[null,{},'true'],[true,1,false,true]];
    const select=(xs: JsonValue[])=>{const result = run(marker("xs|filter('${item|equals(true)}')"),{xs}); assert.ok(Array.isArray(result)); return result;};
    for(const xs of lists){
        assert.deepEqual(run(marker("xs|filter('${true}')"),{xs}),xs);
        assert.deepEqual(select(xs),xs.filter(x=>x===true));
        assert.deepEqual(select(select(xs)),select(xs));
        for(const ys of lists)assert.deepEqual(select([...xs,...ys]),[...select(xs),...select(ys)]);
    }
});

test('matches is a boolean predicate and shorterFrom compares rendered strings with stable ties',()=>{
    assert.equal(run(marker('x|matches("^a+$")'),{x:'aaa'}),true);
    assert.equal(run(marker('x|matches("^a+$")'),{x:'abc'}),false);
    assert.equal(run(marker('x|matches("^a+$")'),{x:123}),false);
    assert.equal(run(marker('a|shorterFrom("b")'),{a:'longer',b:'x'}),'x');
    assert.equal(run(marker('a|shorterFrom("b")'),{a:'a',b:'b'}),'a');
    assert.equal(run(marker('a|shorterFrom("b")'),{a:'x',variables:{b:marker('longer')},longer:'longer'}),'x');
    for(const expr of ['x|matches("[")','x|matches(7)','a|shorterFrom()'])
        assert.ok(errorsOrThrow(compileValueTemplate(marker(expr))),expr);
    assert.ok(errorsOrThrow(ok(compileValueTemplate(marker('a|shorterFrom("b")')))({a:'a',b:42})));
});
