import {errorsOrThrow} from '@laoban/errors';
import type {JsonValue} from '../src/index';
import {compileValueTemplate,compileTextTemplate,defaultFunctions,truthy} from '../src/index';
import {valueOrThrow,errorsException} from '@laoban/errors';
import {test} from 'node:test'
import assert from 'node:assert/strict'


const run=(source: string,d: JsonValue={},functions=defaultFunctions)=>valueOrThrow(valueOrThrow(compileValueTemplate(source,functions))(d))
const marker=(s: string)=>'$'+'{'+s+'}'
test('Haskell typed template: whole placeholder retains native values, absence differs from null',()=>{
    for(const v of [null,false,0,0.5,'',[],{},[false],{x:1}])assert.deepEqual(run(marker('v'),{v}),v)
    assert.equal(run(marker('v')),undefined)
    assert.equal(run('prefix '+marker('v')),undefined)
    assert.equal(run('prefix '+marker('v'),{v:null}),'prefix null')
    assert.equal(run(''), '');assert.equal(run('literal ${unclosed'),'literal ${unclosed')
    assert.equal(run(marker('')),'${}')
})
test('Haskell native primitives, quoted paths, arrays and literal markers',()=>{
    for(const [source,expected] of ([['false',false],['0.5',0.5],['-1e3',-1000],['null',null],["'false'",'false'],["'a.b'",'a.b'],["'a}b'",'a}b']] satisfies [string, JsonValue][]))assert.equal(run(marker(source)),expected)
    assert.equal(run(marker("module.'custom.flag'"),{module:{'custom.flag':true}}),true)
    assert.equal(run(marker("'x.y'.a.0"),{'x.y':{a:['yes']}}),'yes')
    assert.equal(run(marker('constructor')),undefined)
})
test('Haskell functions bind once; typed defaults distinguish false, zero, empty and null',()=>{
    for(const v of [false,0,''])assert.equal(run(marker('v|default(42)'),{v}),v)
    assert.equal(run(marker('v|default(42)'),{v:null}),42)
    assert.equal(run(marker('v|default(null)')),null)
    assert.equal(run(marker('v|default(false)')),false)
    assert.equal(run(marker('v|default("42")')),'42')
    assert.equal(run(marker("v|defaultFrom(properties.'a.b')"),{properties:{'a.b':7}}),7)
    assert.equal(run(marker('v|default(UNKNOWN)|toLowerCase')),'unknown')
    assert.equal(run(marker('v|toLowerCase|default(UNKNOWN)')),'UNKNOWN')
    assert.equal(run(marker('v|toPackage|lastSegment|toUpperCase'),{v:'foo.bar'}),'BAR')
    assert.equal(run(marker('v|forwardSlashToDot'),{v:'a/b'}),'a.b')
    assert.equal(run(marker('v|lastSegment'),{v:'a/b/'}),'b')
})
test('Haskell ternary is lazy but validates both branches, pipelines bind first',()=>{
    const custom=new Map(defaultFunctions);custom.set('fail',()=>({value:()=>({errors:['boom']})}))
    assert.equal(run(marker("enabled ? 'yes' : x|fail"),{enabled:true},custom),'yes')
    assert.deepEqual(valueOrThrow(compileValueTemplate(marker("enabled ? 'yes' : x|fail"),custom))({enabled:false}),{errors:['boom']})
    assert.equal(run(marker("false ? 1 : true ? 2 : 3")),2)
    assert.equal(run(marker("(true ? 'a' : 'b')|toUpperCase")),'A')
    for(const s of ['x||bad','x|unknown','x|default()','x|toUpperCase(1)','x..y','true ? 1','true ? 1 : x|unknown'])assert.ok(errorsOrThrow(compileValueTemplate(marker(s))),s)
    assert.deepEqual(valueOrThrow(compileValueTemplate(marker('missing')+marker('x|fail'),custom))({}),{errors:['boom']})
})
test('Haskell truthiness treats empty containers as true',()=>{
    for(const v of [undefined,null,false,0,''])assert.equal(truthy(v),false)
    for(const v of [true,1,-1,'false','0',[],{}])assert.equal(truthy(v),true)
})
test('compile and evaluation warnings survive custom pipeline and independent placeholders',()=>{
    let bound=0
    const registry=new Map(defaultFunctions)
    registry.set('notice',()=>{bound++;return {value:(_d,v)=>({value:v,warnings:['evaluated']}),warnings:['bound']}})
    const compiled=compileValueTemplate(marker('a|notice')+' '+marker('b|notice'),registry)
    assert.equal(bound,2);assert.deepEqual(compiled.warnings,['bound','bound'])
    assert.deepEqual(valueOrThrow(compiled)({a:1,b:2}),{value:'1 2',warnings:['evaluated','evaluated']})
    assert.deepEqual(valueOrThrow(compiled)({a:3,b:4}),{value:'3 4',warnings:['evaluated','evaluated']})
    assert.equal(bound,2)
    const bad=compileValueTemplate(marker('x|notice')+marker('x|unknown')+marker('a||bad'),registry)
    assert.equal(errorsOrThrow(bad).length,2);assert.deepEqual(bad.warnings,['bound'])
})

test('only deliberate template syntax errors become diagnostics',()=>{
    const bad=marker('x|unknown')+marker('x..y');
    assert.deepEqual(compileValueTemplate(bad),{errors:[
        marker('x|unknown')+': Unknown function: unknown',
        marker('x..y')+': Empty path segment'
    ]});
    for(const error of [new SyntaxError('binder fault'),new Error('binder fault'),errorsException(['binder fault'])]){
        const registry=new Map(defaultFunctions);
        registry.set('broken',()=>{throw error});
        assert.throws(()=>compileValueTemplate(marker('x|broken'),registry),caught=>caught===error);
        assert.throws(()=>compileTextTemplate(marker('x|broken'),registry),caught=>caught===error);
    }
});

test('strict text shares the template parser but refuses missing/null interpolation',()=>{
    const render=valueOrThrow(compileTextTemplate(marker('v')));
    for(const v of [false,0,''])assert.equal(valueOrThrow(render({v})),String(v));
    assert.ok(errorsOrThrow(render({})));assert.ok(errorsOrThrow(render({v:null})));
    assert.equal(valueOrThrow(valueOrThrow(compileTextTemplate('echo '+marker('v|default(ok)')))({})),'echo ok');
});
