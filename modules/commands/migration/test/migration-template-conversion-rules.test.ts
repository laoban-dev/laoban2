import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {convertLegacyFileDeclaration,conversionParent,conversionParentDeletes,selectTemplateInheritance,
    templateWriteAction,validateTemplateOutputPaths} from '../src/migration-template-conversion-rules';
import type {LegacyFile,LegacyTemplate} from '../src/migration-template-conversion-rules';
import {inventoryFixture} from '../test-support/migration-inventory-fixture';

const {formats}=inventoryFixture();
const descriptor='templates/child/.template.json';
const resolve=(base:string,ref:string)=>base+'/'+ref;
const convert=(item:DocumentValue,target:string|undefined='out',doc:DocumentObject={},effective:ReadonlyMap<string,LegacyFile>=new Map())=>
    convertLegacyFileDeclaration(descriptor,doc,{item,target},effective,formats,resolve);
const sourceFile=(target:string,source:string,packageJson=false):LegacyFile=>({target,layers:[{source,templated:false}],sample:false,packageJson});

test('conversion resolves explicit targets and source precedence, including nullish fallback',()=>{
    assert.deepEqual(convert({target:'dest',file:null,source:null},'out',{defaultSrcPrefix:'common/'}),{
        kind:'file',file:sourceFile('dest','templates/child/common/dest')
    });
    assert.deepEqual(convert({file:'first',source:'second'}),{
        kind:'file',file:sourceFile('out','templates/child/first')
    });
    assert.deepEqual(convertLegacyFileDeclaration(descriptor,{}, {item:{file:'file.txt'},target:undefined},new Map(),formats,resolve),{
        kind:'file',file:sourceFile('file.txt','templates/child/file.txt')
    });
    assert.equal(conversionParent({src:'../base'}),'../base');
    assert.deepEqual(conversionParentDeletes({src:'../base',delete:['a','b']}),['a','b']);
    assert.throws(()=>conversionParent(null),/Invalid template parent/);
    assert.throws(()=>conversionParentDeletes({delete:['a',42]}),/Invalid parent delete declaration/);
});

test('first declaration error preserves field order and legacy validation precedence',()=>{
    const cases:readonly [DocumentValue,RegExp][]=[
        [null,/Invalid legacy file declaration/],
        [{target:42,unknown:true},/Missing target/],
        [{z:true,a:true,directory:{}},/unsupported file field z/],
        [{directory:{nested:true},sample:42},/unsupported nested directory/],
        [{sample:42,templated:'bad',source:[]},/invalid sample flag/],
        [{templated:'bad',source:[],postProcess:'bad'},/unsupported templating syntax/],
        [{source:[],postProcess:'bad'},/invalid source/],
        [{postProcess:'bad',mergeWithParent:'bad'},/unsupported post-processor bad/],
        [{postProcess:'packageJson()',mergeWithParent:'bad'},/requires package.json target/],
        [{mergeWithParent:'bad'},/unsupported merge format/],
        [{source:['same','same']},/multiple sources require structured merge/]
    ];
    for(const [item,error] of cases)assert.throws(()=>convert(item),error);
    assert.deepEqual(convert({directory:{},sample:42,templated:'bad',source:[],postProcess:'bad'}),{
        kind:'directory',target:'out',warning:descriptor+': empty directory out needs manual review (V2 generates files only)'
    });
});

test('package base precedes inherited layers and duplicate source identities keep their first attributes',()=>{
    const previous:LegacyFile={...sourceFile('package.json','templates/child/base.json',true),layers:[
        {source:'templates/child/base.json',templated:false},{source:'templates/parent/package.json',templated:false}
    ]};
    const effective=new Map([['package.json',previous]]);
    assert.deepEqual(convert({postProcess:'packageJson(base.json)',mergeWithParent:'json',source:['base.json','child.json'],
        template:{as:'${}'},sample:true},'package.json',{},effective),{
        kind:'file',file:{target:'package.json',layers:[
            {source:'templates/child/base.json',templated:true,parse:'json'},
            {source:'templates/parent/package.json',templated:false,parse:'json'},
            {source:'templates/child/child.json',templated:true,parse:'json'}
        ],sample:true,packageJson:true}
    });
    assert.deepEqual(convert({source:'next.json',postProcess:'checkEnv(SECRET)'},'package.json',{},effective),{
        kind:'file',file:sourceFile('package.json','templates/child/next.json')
    });
    assert.equal(previous.layers.length,2);
});

test('only a registered, nonoverlapping single parent without deletes remains inherited',()=>{
    const a=sourceFile('a','base/a'),b=sourceFile('b','child/b');
    const base:LegacyTemplate={files:new Map([['a',a]]),parents:[],own:new Set(['a']),deleted:false};
    const child:LegacyTemplate={files:new Map([['a',a],['b',b]]),parents:['base'],own:new Set(['b']),deleted:false};
    const cache=new Map([['base',base]]),registered=new Map([['base','base-name']]);
    assert.deepEqual(selectTemplateInheritance(child,cache,registered),{parent:'base-name',selected:[b]});
    for(const legacy of [{...child,deleted:true},{...child,own:new Set(['a','b'])},{...child,parents:['base','other']}])
        assert.deepEqual(selectTemplateInheritance(legacy,cache,registered),{parent:undefined,selected:[a,b]});
    assert.deepEqual(selectTemplateInheritance(child,cache,new Map()),{parent:undefined,selected:[a,b]});
});

test('case-insensitive duplicate errors precede parent collisions; repairs require exact previous bytes',()=>{
    const targets=(...paths:string[])=>paths.map(target=>({target}));
    assert.throws(()=>validateTemplateOutputPaths(targets('a','a/b','A')),/Conflicting template migration path: A/);
    assert.throws(()=>validateTemplateOutputPaths(targets('A','a/B')),/File\/parent path collision: a\/b/);
    assert.deepEqual([...validateTemplateOutputPaths(targets('A/b','a/c'))],['a/b','a/c']);
    const bytes=(s:string)=>new TextEncoder().encode(s);
    const planned={target:'x',bytes:bytes('new'),previous:bytes('old')};
    assert.equal(templateWriteAction(planned,{kind:'missing'},false),'create');
    assert.equal(templateWriteAction(planned,{kind:'file',bytes:bytes('new')},false),'unchanged');
    assert.equal(templateWriteAction(planned,{kind:'file',bytes:bytes('old')},true),'replace');
    assert.throws(()=>templateWriteAction(planned,{kind:'file',bytes:bytes('old')},false),/repair access is unavailable/);
    assert.throws(()=>templateWriteAction(planned,{kind:'file',bytes:bytes('edited')},true),/Existing template differs/);
    assert.throws(()=>templateWriteAction(planned,{kind:'directory'},true),/Existing template differs/);
});
