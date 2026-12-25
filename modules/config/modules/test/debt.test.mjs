import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const require=createRequire(import.meta.url);
const {loadDebt,parseDebt,parseComponentDefinitions,selectDebt}=require('../src/index');
const {standardFileFormats}=require('@laoban/config-discovery');
const {localFileAccess}=require('@laoban/filesystem-local');
const formats=standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
const fixture=async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-debt-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const marker=join(root,'.laoban'),nested=join(root,'nested');
    await mkdir(join(marker,'bundles'),{recursive:true});
    await mkdir(nested);
    const put=(name,doc)=>writeFile(join(marker,name),typeof doc==='string'?doc:JSON.stringify(doc));
    const load=()=>loadDebt(localFileAccess,nested,formats);
    return {root,marker,nested,put,load};
};
const descriptions={
    architecture:{description:'Architecture'},
    performance:{description:'Performance'},
    testing:{description:'Verification'}
};
test('debt types use canonical graph inheritance, diamond precedence and local field overrides',async t=>{
    const {put,load}=await fixture(t);
    await put('components.yaml',{execution:{},foundation:{},unused:{}});
    await put('bundles/base.yaml',descriptions);
    await put('bundles/left.yaml',{parents:['base'],performance:{description:'Left description',inScope:false}});
    await put('bundles/right.yaml',{parents:['./base.yaml'],architecture:{description:'Right description'},testing:{inScope:false}});
    await put('debt-types.yaml',{parents:['bundles/left','bundles/right'],performance:{reason:'Deferred'},testing:{inScope:true}});
    await put('debt.yaml',{execution:{a:{type:'architecture',description:'Boundary'},p:{type:'performance',description:'Expensive'}},
        foundation:{t:{type:'testing',description:'Weak test'}}});
    const result=await load();
    assert.ok(result.value,JSON.stringify(result));
    const k=result.value;
    assert.deepEqual(k.components,['execution','foundation','unused']);
    assert.deepEqual(k.types.get('architecture'),{description:'Right description',inScope:true});
    assert.deepEqual(k.types.get('performance'),{description:'Left description',inScope:false,reason:'Deferred'});
    assert.deepEqual(k.types.get('testing'),{description:'Verification',inScope:true});
    assert.equal(k.findings.length,3);
    const view=selectDebt(k,{}).value;
    assert.deepEqual(view.findings.map(f=>f.id),['a','t']);
    assert.deepEqual(view.types.map(t=>t.name),['architecture','testing']);
    assert.equal(view.excludedOutOfScope,1);
    const selected=selectDebt(k,{component:'execution',type:'performance',includeOutOfScope:true}).value;
    assert.deepEqual(selected.findings.map(f=>f.id),['p']);
    assert.equal(selected.types[0].inScope,false);
    assert.equal(selected.excludedOutOfScope,0);
    assert.match(selectDebt(k,{component:'nonexistent'}).errors[0],/Unknown component/);
    assert.match(selectDebt(k,{type:'nonexistent'}).errors[0],/Unknown debt type/);
});
test('missing optional files produce empty knowledge; components need not have modules',async t=>{
    const {put,load}=await fixture(t);
    assert.deepEqual((await load()).value,{components:[],types:new Map(),findings:[]});
    await put('components.yaml',{future:{}});
    await put('debt-types.yaml',{architecture:{description:'Architecture'}});
    await put('debt.yaml',{future:{first:{type:'architecture',description:'Known debt'}}});
    assert.deepEqual((await load()).value.findings.map(f=>f.component),['future']);
});
test('unknown components and unknown debt types fail even if out-of-scope or filtered later',()=>{
    const components=parseComponentDefinitions('components.yaml',{execution:{}}).value;
    const types=new Map([['architecture',{description:'Architecture',inScope:false}]]);
    const bad=parseDebt('debt.yaml',{missing:{a:{type:'architecture',description:'x'}},execution:{b:{type:'missing',description:'y'}}},components,types);
    assert.match(bad.errors.join('\n'),/unknown component missing/);
    assert.match(bad.errors.join('\n'),/execution.b.type: unknown debt type missing/);
    assert.equal(bad.value,undefined);
});
test('findings validate required, optional and unexpected fields',()=>{
    const components=parseComponentDefinitions('components.yaml',{execution:{}}).value;
    const types=new Map([['architecture',{description:'Architecture',inScope:true}]]);
    const good={type:'architecture',description:'A',impact:'high',evidence:'E',resolution:'R',affectedModules:['m']};
    assert.deepEqual(parseDebt('debt.yaml',{execution:{a:good}},components,types).value.findings,
        [{component:'execution',id:'a',...good}]);
    for(const fields of [null,[],{...good,description:' '},{...good,impact:4},{...good,evidence:false},{...good,resolution:[]},
        {...good,affectedModules:['']},{...good,unknown:1},{}]){
        const bad=parseDebt('debt.yaml',{execution:{a:fields}},components,types);
        assert.match(bad.errors.join('\n'),/execution.a/);
    }
    assert.ok(parseDebt('debt.yaml',[],components,types).errors);
    assert.ok(parseDebt('debt.yaml',{execution:[]},components,types).errors);
});
test('invalid vocabulary, missing parents, cycles and duplicate YAML keys are rejected',async t=>{
    const {put,load}=await fixture(t);
    for(const [doc,expected] of [
        [{a:{inScope:false}},/description: required/],
        [{a:{description:'A',inScope:'false'}},/inScope: expected boolean/],
        [{a:{description:' '}},/description: expected non-empty string/],
        [{a:{description:'A',reason:5}},/reason: expected non-empty string/],
        [{a:{description:'A',typo:true}},/unknown fields: typo/],
        [{parents:['missing']},/Missing configuration file/],
        [{parents:'bad'},/parents: expected list/],
        [{parents:['debt-types']},/Dependency cycle/],
        ['a: {description: first}\na: {description: second}\n',/keys must be unique/i]
    ]){
        await put('debt-types.yaml',doc);
        const result=await load();
        assert.match(result.errors?.join('\n')??'',expected,JSON.stringify(doc));
    }
    await put('debt-types.yaml',{parents:['bundles/base'],a:{description:'Override'}});
    await put('bundles/base.yaml',{a:{inScope:'false'}});
    assert.match((await load()).errors.join('\n'),/inScope: expected boolean/);
});
test('workspace boundaries are respected and malformed debt is not silently treated as empty',async t=>{
    const {put,load,nested}=await fixture(t);
    await put('components.yaml',{execution:{}});
    await put('debt-types.yaml',descriptions);
    await put('debt.yaml',{execution:{a:{type:'architecture',description:'A'}}});
    await mkdir(join(nested,'.laoban'));
    assert.deepEqual((await load()).value,{components:[],types:new Map(),findings:[]});
    await rm(join(nested,'.laoban'),{recursive:true});
    await put('debt.yaml','execution: [\n');
    assert.ok((await load()).errors);
});
