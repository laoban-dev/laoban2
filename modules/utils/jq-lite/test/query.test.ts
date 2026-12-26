import {errorsOrThrow} from '@laoban/errors';
import type {JsonValue} from '../src/index';
import {compileQuery,compileStreamQuery,compileObjectQuery,query,queryStream,queryObject,parseQuery} from '../src/index';
import {valueOrThrow as ok} from '@laoban/errors';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';


const run=(source: string,input: JsonValue=null)=>ok(query(source,input));
const stream=(source: string,input: JsonValue=null)=>ok(queryStream(source,input));
const report={workspace:{duration:87440,success:true},modules:[
    {name:'@laoban/graph',time:1200,passed:42,failed:0},
    {name:'@laoban/cli',time:75230,passed:56,failed:0}
]};
const modules={'@laoban/graph':{duration:1200,tests:{passed:42,failed:0}},'@laoban/cli':{duration:75230,tests:{passed:56,failed:0}}};
const transform='.modules | map({key: .name, value: {duration: .time, tests: {passed, failed}}}) | from_entries';
test('workspace and per-module measurements form a single reusable dictionary',()=>{
    const source='{workspace: {duration: .workspace.duration, status: .workspace.success}} + ('+transform+')';
    const compiled=ok(compileObjectQuery(source));
    assert.deepEqual(ok(compiled(report)),{workspace:{duration:87440,status:true},...modules});
    assert.deepEqual(ok(compiled({workspace:{duration:0,success:false},modules:[]})),{workspace:{duration:0,status:false}});
    assert.deepEqual(ok(compiled(report)),{workspace:{duration:87440,status:true},...modules});
    assert.deepEqual(ok(queryObject(transform,report)),modules);
    assert.deepEqual(run('.modules | map({(.name): {duration: .time}}) | add',report),
        {'@laoban/graph':{duration:1200},'@laoban/cli':{duration:75230}});
});
test('literal, shorthand, quoted and computed keys, nested objects, field expressions evaluated against same input',()=>{
    const input={a:2,b:5,key:'name with spaces','name with spaces':'value','a.b':4};
    assert.deepEqual(run('{a, "a.b", static: {x: .a}, (.key): (.a + .b), nested: [(.a,.b)]}',input),
        {a:2,'a.b':4,static:{x:2},'name with spaces':7,nested:[2,5]});
    assert.equal(run('."a.b"',input),4);
    assert.equal(run('.[.key]',input),'value');
    assert.deepEqual(run('{missing}',input),{missing:null});
    assert.deepEqual(run('{a:1,a:2}',input),{a:2});
    assert.deepEqual(run('{}'),{});
    assert.deepEqual(stream('{("a","b"):(1,2), other:(3,4)}'),[
        {a:1,other:3},{a:1,other:4},{a:2,other:3},{a:2,other:4},
        {b:1,other:3},{b:1,other:4},{b:2,other:3},{b:2,other:4}
    ]);
    assert.deepEqual(stream('{x: empty}'),[]);
    assert.deepEqual(stream('{(empty): 1}'),[]);
});
test('object transforms, shallow merge, entry aliases, keys and value filtering',()=>{
    const data={a:1,b:2,c:3};
    assert.deepEqual(run('with_entries({key: ("prefix-" + .key), value: (.value * 2)})',data),{'prefix-a':2,'prefix-b':4,'prefix-c':6});
    assert.deepEqual(run('map_values(select(. >= 2) | .+1)',data),{b:3,c:4});
    assert.deepEqual(run('map_values(., .+10)',data),data);
    assert.deepEqual(run('map_values(select(. >= 2))',[1,2,3]),[2,3]);
    assert.deepEqual(run('to_entries',data),[{key:'a',value:1},{key:'b',value:2},{key:'c',value:3}]);
    assert.deepEqual(run('to_entries',[false,null]),[{key:0,value:false},{key:1,value:null}]);
    assert.deepEqual(run('from_entries',[{Key:'x',Value:false},{name:'y',value:0},{Name:'z'},{key:'x',value:null}]),
        {x:null,y:0,z:null});
    assert.deepEqual(run('from_entries',[]),{});
    assert.deepEqual(run('to_entries | map(select(.key != "b")) | from_entries',data),{a:1,c:3});
    assert.deepEqual(run('{a:{x:1},b:0}+{a:{y:2},b:null}'),{a:{y:2},b:null});
    assert.deepEqual(run('.a * .b',{a:{graph:{duration:1200,tags:[1],old:1}},b:{graph:{tests:42,tags:[2],old:null}}}),
        {graph:{duration:1200,tests:42,tags:[2],old:null}});
    assert.deepEqual(run('keys',{'😀':0,'z':0,'\ue000':0,'a':0}),['a','z','\ue000','😀']);
    assert.deepEqual(run('keys',[1,2]),[0,1]);
    assert.deepEqual(run('keys_unsorted',{z:1,a:0}),['z','a']);
});
test('strict single and object result contracts distinguish null, empty, multiple, array and object',()=>{
    for(const [source,count] of [['empty',0],['1,2',2],['.[]',2]] as const)
        assert.deepEqual(errorsOrThrow(query(source,[1,2])),['Expected exactly one JSON result; got '+count+' (use an explicit array or object construction)']);
    for(const source of ['null','[]','false','1','"x"'])assert.deepEqual(errorsOrThrow(queryObject(source,null)),['Expected a JSON object result']);
    assert.equal(run('null'),null);
    assert.deepEqual(run('[empty]'),[]);
    assert.deepEqual(stream('empty'),[]);
    assert.deepEqual(stream('null'),[null]);
    assert.deepEqual(stream('.[]',[]),[]);
    assert.deepEqual(ok(compileQuery('.'))(null),{value:null});
});
test('paths, dynamic indexes, missing values and truthiness are jq rather than JavaScript semantics',()=>{
    assert.deepEqual(stream('.x, .missing, .x.missing, .a[-1], .a[99]',{x:null,a:[1,2]}),[null,null,null,2,null]);
    assert.equal(run('.a[.index]',{a:[3,4],index:1}),4);
    assert.deepEqual(stream('({a:1},{a:2})[("a","b")]'),[1,2,null,null]);
    assert.deepEqual(run('map(. // 99)',[null,false,0,'',[],{}]),[99,99,0,'',[],{}]);
    assert.deepEqual(run('map(select(.))',[null,false,0,'',[],{}]),[0,'',[],{}]);
    assert.deepEqual(stream('(false,null,0,1) // 8'),[0,1]);
    assert.deepEqual(stream('(null,false) // (8,9)'),[8,9]);
    assert.equal(run('empty // 7'),7);
    assert.deepEqual(run('[.[] | values]',[null,0,false,1]),[0,false,1]);
    assert.equal(run('has("x")',{x:null}),true);
    assert.equal(run('has("x")',{}),false);
    assert.equal(run('has(0)',[null]),true);
    assert.equal(run('has(-1)',[1]),false);
});
test('arithmetic, comparison, stream order, precedence, comments and strings',()=>{
    assert.equal(run('1+2*3'),7);assert.equal(run('(1+2)*3'),9);
    assert.equal(run('10-3-2'),5);assert.equal(run('1e2 / -2'),-50);assert.equal(run('5 % 2'),1);
    assert.deepEqual(stream('(1,2)+(10,20)'),[11,12,21,22]);
    assert.deepEqual(stream('1,2 | .+1'),[2,3]);
    assert.deepEqual(stream('false, 1 // 2'),[false,1]);
    assert.equal(run('false and (.x | length)',true),false);
    assert.equal(run('true or (.x | length)',true),true);
    assert.equal(run('{"x":1,"y":[2]} == {"y":[2],"x":1}'),true);
    assert.equal(run('null < false and false < true and true < 0 and 0 < "" and "" < [] and [] < {}'),true);
    assert.equal(run('not',0),false);assert.equal(run('not',false),true);
    assert.deepEqual(run('[1,{"x":1},3] - [{"x":1}]'),[1,3]);
    assert.deepEqual(run('[1]+[2]'),[1,2]);assert.equal(run('"a"+"b"'),'ab');
    assert.deepEqual(run('"a,b,c" / ","'),['a','b','c']);
    assert.equal(run('# comment\n"line\\nquote\\\""'),'line\nquote"');
    assert.equal(run('length','😀x'),2);assert.equal(run('length',null),0);
    assert.equal(run('add',[1,2,3]),6);assert.equal(run('add',[]),null);assert.equal(run('add',{a:1,b:2}),3);assert.deepEqual(run('"" / ","'),[]);
    assert.equal(run('min',[4,2,3]),2);assert.equal(run('max',[4,2,3]),4);
    assert.equal(run('min',[]),null);assert.equal(run('type',{}),'object');
});
test('unknown syntax fails at compilation and invalid operations fail without coercion',()=>{
    for(const source of ['', ' .x trailing','.x?', '$x','.a[1:2]','..','1e','01','[1,]','{a:}','{a:1,}','{.x:1}',
        '{a: 1+2}', 'map','map()','length(1)','map(. ; .)','eval(.)','"\\(1)"','"bad', '1e999','(1','[1','if true then 1 else 2 end'])
        assert.ok(errorsOrThrow(parseQuery(source)),source);
    for(const [source,input] of ([['.a',true],['.[0]',{}],['.[true]',null],['.[]',null],['map(.)',null],
        ['length',false],['from_entries',[{key:2,value:1}]],['from_entries',[{value:1}]],['{(1): 2}',null],
        ['"1"+1',null],['1/0',null],['1%0',null],['1e308*1e308',null],['-true',null],['min',1],['has("a")',[]]] satisfies [string, JsonValue][]))
        assert.ok(errorsOrThrow(queryStream(source,input)),source);
    assert.deepEqual(compileStreamQuery('.foo['),{errors:['JQ-lite syntax: Expected expression at column 6']});
});
test('parser cursor is invocation-local and syntax errors retain their exact columns',()=>{
    const expected=parseQuery('1+2*3');
    for(const [source,message] of [
        ['.x?', 'JQ-lite syntax: Unsupported token "?" at column 3'],
        ['.x trailing', 'JQ-lite syntax: Unexpected token trailing at column 4'],
        ['(1', 'JQ-lite syntax: Expected ) at column 3'],
        ['"bad', 'JQ-lite syntax: Unclosed string at column 1']
    ] as const){
        assert.deepEqual(parseQuery(source),{errors:[message]});
        assert.deepEqual(parseQuery('1+2*3'),expected);
        assert.equal(run('1+2*3'),7);
    }
});
test('ordinary JSON properties including prototype-looking keys are safe data, not inherited properties or mutations',()=>{
    const input: JsonValue=JSON.parse('{"__proto__":{"polluted":true},"constructor":3,"prototype":4}');
    const out=run('to_entries | from_entries',input);
    assert.deepEqual(out,input);assert.equal(Object.getPrototypeOf(out),Object.prototype);
    assert.equal('polluted' in Object.prototype,false);
    assert.equal(run('.constructor',{}),null);assert.equal(run('.toString',{}),null);
    assert.deepEqual(run('{("__proto__"): .}',{safe:true}),JSON.parse('{"__proto__":{"safe":true}}'));
    assert.deepEqual(run('{} + .',input),input);
    const frozen = {a:[1,2],b:{x:2}};
    Object.freeze(frozen.a); Object.freeze(frozen.b); Object.freeze(frozen);
    assert.deepEqual(run('{a:(.a + [3]), b:(.b + {x:4})}',frozen),{a:[1,2,3],b:{x:4}});
    assert.deepEqual(frozen,{a:[1,2],b:{x:2}});
});

// Optional developer verification. No jq install is needed to build or run
// the normal tests. When available, compare a representative subset directly.
const jqVersion=spawnSync('jq',['--version'],{encoding:'utf8'});
test('differential fixtures against native jq when installed', {skip:jqVersion.status!==0?'optional jq executable unavailable':false},()=>{
    const fixtures: [string, JsonValue][]=[
        [transform,report],['{workspace: .workspace} + ('+transform+')',report],['.modules | map({(.name): .time}) | add',report],
        ['with_entries({key: ("x"+.key), value:(.value+1)})',{a:1,b:3}],
        ['{("a","b"):(1,2), c:(3,4)}',null],['map_values(select(.>1))',{x:1,y:2}],
        ['map_values(., .+1)',[1,2,3]],['map(select(.))',[false,0,null,'',[],{}]],
        ['[.[]|values]',[null,false,0]],['(false,null,0) // 10',null],['false, 1 // 2',null],
        ['1,2|.+1',null],['(1,2)+(10,20)',null],['.a[.i]',{a:[1,2],i:-1}],
        ['({a:1},{a:2})[("a","b")]',null],['to_entries | from_entries',{foo:1,bar:null}],
        ['from_entries',[{Key:'x',Value:0},{name:'y',value:false}]],['{a:{a:1}}+{a:{b:1}}',null],['{a:{x:1,b:[1]}}*{a:{y:2,b:[2]}}',null],
        ['.["x.y"]',{'x.y':false}],['keys',{'😀':0,'\ue000':0,z:0}],['[1,2]-[1]',null],
        ['"😀x"|length',null],['null|has("x")',null],['has(-1)',[1]],['min',[4,1,3]],['add',[]],['add',{a:1,b:2}],['"" / ","',null],['(.[])+(empty)',null],
        ['[.[]|select(.>2)|. * 2]',[1,2,3,4]],['null<false and false<true and true<0',null],
        ['{x:(empty)}',null],['{("x"):."missing"}',{}],['.[1.5]',[1,2,3]]
    ];
    for(const [source,input] of fixtures){
        const jq=spawnSync('jq',['-c',source],{input:JSON.stringify(input)+'\n',encoding:'utf8',timeout:5000});
        assert.equal(jq.status,0,source+' '+jq.stderr);
        const expected: unknown=jq.stdout.trim()?jq.stdout.trim().split('\n').map(line=>JSON.parse(line)):[];
        assert.deepEqual(stream(source,input),expected,source);
    }
});
