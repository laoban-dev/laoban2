import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {evaluateArchitecture,parseArchitectureConfig,acquireAndCheckArchitecture}=require('../src');
const {value,errors}=require('@laoban/errors');
const config=(policies,extra={})=>parseArchitectureConfig({policies,...extra}).value;
const dep=(name,scope='production')=>({name,scope});
const module=(name,options={})=>({name,file:name+'/module.laoban.yaml',directory:name,component:'core',language:'typescript',authored:{},links:[],...options});
const cls=(name,file='a/src/index.ts',extendsImplementation=false)=>({name,file,line:1,extendsImplementation});
const facts=(dependencies=[],classes=[],imports=[])=>({dependencies,classes,imports});
const run=(policy,modules,entries=[],defs=new Map(),extra={})=>evaluateArchitecture(config(policy,extra),modules,defs,new Map(entries));

test('opt-in policy names and whitelist validation fail closed',()=>{
    assert.deepEqual(parseArchitectureConfig(undefined).value.policies,[]);
    assert.deepEqual(parseArchitectureConfig(false).value.policies,[]);
    for(const bad of [null,true,{}, {policies:['typo']},{policies:['hexagonal'],typo:true},
        {policies:['no-classes'],classWhitelist:[{file:'../x.ts',name:'X',why:'x'}]},
        {policies:['no-classes'],classWhitelist:[{file:'a/x.ts',name:'X',why:''}]}])
        assert.ok(parseArchitectureConfig(bad).errors,JSON.stringify(bad));
});

test('hexagonal direction, external peer/production and dev exemption',()=>{
    const modules=[
        module('core',{links:[dep('storage'),dep('app','peer'),dep('storage','development')]}),
        module('storage',{roles:['adapter'],links:[dep('core'),dep('other','peer')]}),
        module('other',{roles:['adapter']}),
        module('app',{roles:['composition'],links:[dep('storage'),dep('core')]}),
        module('tests',{links:[dep('storage','development')]})
    ];
    const entries=[['core',facts([dep('db'),dep('http','peer'),dep('test','development')])],
        ['storage',facts([dep('db')])],['app',facts([dep('cli')])]];
    const r=run(['hexagonal'],modules,entries);
    assert.deepEqual(r.violations.map(v=>[v.module,v.code]),[
        ['core','forbidden-role-dependency'],['core','forbidden-role-dependency'],
        ['core','external-dependency'],['core','external-dependency'],['storage','forbidden-role-dependency'],['app','external-dependency']]);
    assert.equal(run([],modules,entries).violations.length,0);
    assert.equal(run(['hexagonal'],[module('bad',{roles:['adapter','composition']})]).violations[0].code,'invalid-role');
});

test('source imports catch builtins and undeclared packages including dev-only internal links',()=>{
    const modules=[module('a',{links:[dep('b','development')]}),module('b')];
    const location={file:'a/x.ts',line:3};
    const sources=[{...location,name:'node:fs',builtin:true},{...location,name:'b',builtin:false},{...location,name:'unknown',builtin:false}];
    const r=run(['hexagonal'],modules,[['a',facts([],[],sources)]]);
    assert.deepEqual(r.violations.map(v=>[v.code,v.line]),[['external-import',3],['undeclared-import',3],['undeclared-import',3]]);
});

test('class and inheritance are independent checks; exceptions match exact file and name',()=>{
    const modules=[module('a')], entries=[['a',facts([],[
        cls('Allowed','a/src/index.ts',true),cls('Allowed','a/src/other.ts'),cls(null)])]];
    const exception={file:'a/src/index.ts',name:'Allowed',why:'External interface'};
    const r=run(['no-classes','no-implementation-inheritance'],modules,entries,new Map(),{classWhitelist:[exception]});
    assert.deepEqual(r.violations.map(v=>v.code),['class','class','implementation-inheritance']);
    assert.deepEqual(r.exceptions,[{policy:'no-classes',...exception}]);
    assert.equal(run(['no-implementation-inheritance'],modules,entries,new Map(),{inheritanceWhitelist:[exception]}).violations.length,0);
});

test('components uses all link kinds, checks direct rather than transitive permissions and reports both cycle kinds',()=>{
    const defs=new Map([['core',{dependsOn:[]}],['mid',{dependsOn:['core']}],['outer',{dependsOn:['mid']}]]);
    const modules=[module('a',{component:'outer',links:[dep('b','development')]}),module('b',{component:'core',links:[dep('a')]}),module('c',{component:'unknown',links:[dep('missing')]})];
    const r=run(['components'],modules,[],defs);
    assert.deepEqual(r.violations.map(v=>v.code),['unknown-component','forbidden-component-dependency','forbidden-component-dependency','unknown-module','module-cycle','observed-component-cycle']);
    defs.set('outer',{dependsOn:['mid'],exceptions:[{from:'a',to:'b',why:'temporary integration'}]});
    const approved=run(['components'],modules,[],defs);
    assert.equal(approved.exceptions.length,1);
    assert.ok(approved.violations.some(v=>v.code==='observed-component-cycle'));
    defs.set('core',{dependsOn:['outer']});
    assert.ok(run(['components'],modules,[],defs).violations.some(v=>v.code==='declared-component-cycle'));
});

test('no opt-in or component-only checks never acquire language sources; missing language and failed reads are failures',async()=>{
    const modules=[module('a',{language:'java'}),module('b')],defs=new Map([['core',{dependsOn:[]}]]);
    const never={list:async()=>assert.fail('list'),read:async()=>assert.fail('read')};
    for(const policies of [[],['components']])
        assert.equal((await acquireAndCheckArchitecture(config(policies),'.',modules,defs,never,new Map())).violations.length,0);
    const sources={list:async()=>value(['b/a.ts','b/b.ts']),read:async(_root,file)=>file.endsWith('a.ts')?errors('unreadable'):value({file,text:'x'})};
    const lang={sourceFile:f=>f.endsWith('.ts'),dependencies:()=>value([]),source:({file})=>value({classes:[cls('X',file)],imports:[]})};
    const r=await acquireAndCheckArchitecture(config(['no-classes']),'.',modules,defs,sources,new Map([['typescript',lang]]));
    assert.deepEqual(r.violations.map(v=>v.code),['acquisition-failed','acquisition-failed','class']);
});

test('a language adapter can acquire dependency facts from a native manifest via the same source port',async()=>{
    const java=module('java-core',{language:'java'});
    const xml='<dependency><artifactId>database</artifactId></dependency>';
    const readPaths=[];
    const result=await acquireAndCheckArchitecture(config(['hexagonal']),'.',[java],new Map(),{
        list:async()=>value(['java-core/pom.xml']),
        read:async(_root,file)=>{readPaths.push(file);return value({file,text:xml});}
    },new Map([['java',{
        sourceFile:file=>file.endsWith('.java'),source:()=>assert.fail('no Java source in fixture'),
        dependencies:async(module,read)=>{
            const pom=await read(module.directory+'/pom.xml');
            assert.equal(pom.value.text,xml);
            return value([dep('database'),dep('junit','development')]);
        }
    }]]));
    assert.deepEqual(readPaths,['java-core/pom.xml']);
    assert.deepEqual(result.violations.map(v=>[v.code,v.message]),[['external-dependency','behaviour module declares production dependency database']]);
});

test('architecture metrics retain clean scopes and distinguish workspace findings from a workspace component',()=>{
    const {architectureMeasurements}=require('../src');
    const modules=[module('a',{component:'workspace'}),module('b',{component:'@workspace'}),module('c',{component:null})];
    const report={policies:['components','hexagonal'],moduleCount:3,exceptions:[],violations:[
        {policy:'components',code:'module-cycle',message:'cycle'},
        {policy:'hexagonal',code:'external-import',module:'a',message:'bad'},
        {policy:'hexagonal',code:'external-import',module:'b',message:'bad'},
        {policy:'hexagonal',code:'external-dependency',module:'c',message:'bad'},
        {policy:'hexagonal',code:'acquisition-failed',module:'b',message:'unreadable'}
    ]};
    const {architecture}=architectureMeasurements(report,modules,['empty','workspace']);
    assert.deepEqual(architecture.components.values,{'@component:@workspace':0,'@unassigned':0,'@workspace':1,empty:0,workspace:0});
    assert.deepEqual(architecture.hexagonal.values,{'@component:@workspace':1,'@unassigned':1,'@workspace':0,empty:0,workspace:1});
    assert.deepEqual(architecture.hexagonal.errors,['unreadable']);
    assert.equal(architecture.components.errors,undefined);
});

test('ambient technology facts use the existing hexagonal role policy and metrics',async()=>{
    const {architectureMeasurements}=require('../src');
    const modules=[module('a'),module('adapter',{roles:['adapter']}),module('root',{roles:['composition']})];
    const globals=file=>[{file,line:2,name:'ambientTechnology'}];
    const sourceFiles=modules.map(m=>m.directory+'/source.ts');
    const sources={
        list:async()=>value(sourceFiles),
        read:async(_root,file)=>value({file,text:'reference'})
    };
    const languages=new Map([['typescript',{
        sourceFile:()=>true,dependencies:()=>value([]),
        source:({file})=>value({classes:[],imports:[],globals:globals(file)})
    }]]);
    const r=await acquireAndCheckArchitecture(config(['hexagonal']),'.',modules,new Map(),sources,languages);
    assert.deepEqual(r.violations.map(v=>[v.module,v.code,v.line,v.message]),[
        ['a','external-global',2,'behaviour module references external global ambientTechnology'],
        ['root','external-global',2,'composition module references external global ambientTechnology']
    ]);
    assert.deepEqual(architectureMeasurements(r,modules,['core']).architecture.hexagonal.values,{'@workspace':0,core:2});
    const ignored=await acquireAndCheckArchitecture(config(['no-classes']),'.',modules,new Map(),sources,languages);
    assert.deepEqual(ignored.violations,[]);
});
