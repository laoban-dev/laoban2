import {test} from 'node:test';
import assert from 'node:assert/strict';
import {errors,isErrors,value,valueOrThrow} from '@laoban/errors';
import {acquireAndCheckArchitecture,architectureMeasurements,evaluateArchitecture,parseArchitectureConfig,validateArchitecturePolicies} from '../src';
import type {ArchitectureModule,ArchitectureSources} from '../src';

const moduleAt=(name:string,directory:string,component:string|null,role='custom'):ArchitectureModule=>({
    name,directory,component,role,language:null,links:[],resolved:{},
    file:(directory==='.'?'':directory+'/')+'module.laoban.yaml'
});
const catalogue=new Map<string,unknown>([
    ['core',{directories:['modules/core','legacy/core']}],
    ['ui',{directories:['modules/ui']}],
    ['other',{directories:['.']}]
]);
const forbiddenIO={
    list:async()=>assert.fail('Must not list sources'),
    read:async()=>assert.fail('Must not read source contents'),
    inspectFile:async()=>assert.fail('Must not inspect files')
};
const config=(raw:unknown)=>valueOrThrow(parseArchitectureConfig(raw));

test('component placement checks the declared component, exact and descendant paths, independently of role or graph selection',async()=>{
    const modules=[
        moduleAt('exact','modules/core','core'),moduleAt('nested','modules/core/foo/bar','core'),
        moduleAt('second-root','legacy/core/nested','core'),moduleAt('root','.','other'),
        moduleAt('prefix','modules/core-other','core'),moduleAt('wrong','modules/ui/pkg','core','fixture'),
        moduleAt('wrong-case','modules/Core/pkg','core'),moduleAt('missing','modules/ui/pkg',null),
        moduleAt('unknown','modules/ui/pkg','unknown')
    ];
    const settings=config({policies:['component-ownership','membership'],roles:['custom','fixture'],requireComponent:true,
        componentGraph:{excludeRoles:['fixture']}});
    const report=await acquireAndCheckArchitecture(settings,'.',modules,catalogue,forbiddenIO,new Map());
    const placement=report.violations.filter(v=>v.policy==='component-ownership');
    assert.deepEqual(placement.map(v=>[v.module,v.code,v.file]),[
        ['prefix','misplaced-module','modules/core-other/module.laoban.yaml'],
        ['wrong','misplaced-module','modules/ui/pkg/module.laoban.yaml'],
        ['wrong-case','misplaced-module','modules/Core/pkg/module.laoban.yaml']
    ]);
    assert.match(placement[1]!.message,/wrong declares component core.*modules\/ui\/pkg.*modules\/core, legacy\/core/);
    assert.deepEqual(report.violations.filter(v=>v.policy==='membership').map(v=>v.module),['missing','unknown']);
    assert.deepEqual(architectureMeasurements(report,modules,catalogue.keys()).architecture?.['component-ownership']?.values,
        {'@workspace':0,'@unassigned':0,core:3,ui:0,other:0,unknown:0});
});

test('policies are independent and disabled by default, including for legacy components without directory fields',async()=>{
    const modules=[moduleAt('core','elsewhere','core')];
    const legacy=new Map([['core',{dependsOn:[]}]]);
    const report=await acquireAndCheckArchitecture(config({policies:['components'],requiredModuleFiles:['README.md']}),
        '.',modules,legacy,forbiddenIO,new Map());
    assert.deepEqual(report.violations,[]);
    assert.ok(!isErrors(validateArchitecturePolicies(config({}),[],legacy)));
    assert.ok(isErrors(validateArchitecturePolicies(config({}),['component-ownership'],legacy)));
    const missing=evaluateArchitecture(config({policies:['component-ownership']}),modules,legacy,new Map());
    assert.deepEqual(missing.violations.map(v=>v.code),['acquisition-failed']);
});

test('invalid, duplicate, absolute and non-portable path lists are configuration errors, not debt',()=>{
    const invalid=[null,'README.md',[],[42],[''],['foo','foo'],['/a'],['C:/a'],['a\\b'],['../a'],['a/../b'],
        ['a//b'],['./a'],['a/'],['a*'],['a?'],['a:stream'],['a.'],['a '],['NUL.txt'],['${path}']];
    for(const raw of invalid){
        assert.ok(isErrors(parseArchitectureConfig({requiredModuleFiles:raw})),JSON.stringify(raw));
        const definitions=new Map([['core',{directories:raw}]]);
        assert.ok(isErrors(validateArchitecturePolicies(config({}),['component-ownership'],definitions)),JSON.stringify(raw));
    }
    assert.ok(isErrors(parseArchitectureConfig({requiredModuleFiles:['.']})));
    assert.ok(isErrors(parseArchitectureConfig({policies:['required-module-files']})));
    assert.ok(isErrors(validateArchitecturePolicies(config({}),['required-module-files'])));
    assert.ok(!isErrors(validateArchitecturePolicies(config({}),['component-ownership'],catalogue)));
});

test('required file inspection is exact, module-relative, language-independent and skips no roles',async()=>{
    const modules=[moduleAt('root','.','other'),moduleAt('core','modules/core','core'),moduleAt('fixture','modules/core/tests','core','test')];
    const queried:string[]=[];
    const present=new Set(['README.md','docs/contract.md','modules/core/README.md','modules/core/tests/docs/contract.md']);
    const sources:ArchitectureSources={...forbiddenIO,inspectFile:async(root,file)=>{
        assert.equal(root,'workspace');queried.push(file);return value(present.has(file));
    }};
    const report=await acquireAndCheckArchitecture(config({policies:['required-module-files'],requiredModuleFiles:['README.md','docs/contract.md']}),
        'workspace',modules,catalogue,sources,new Map());
    assert.deepEqual(queried,['README.md','docs/contract.md','modules/core/README.md','modules/core/docs/contract.md',
        'modules/core/tests/README.md','modules/core/tests/docs/contract.md']);
    assert.deepEqual(report.violations.map(v=>[v.module,v.code,v.file]),[
        ['core','missing-module-file','modules/core/docs/contract.md'],['fixture','missing-module-file','modules/core/tests/README.md']
    ]);
    assert.deepEqual(architectureMeasurements(report,modules,catalogue.keys()).architecture?.['required-module-files']?.values,
        {'@workspace':0,core:2,other:0,ui:0});
});

test('failed or unavailable inspection is incomplete evidence, never a missing file or a green result',async()=>{
    const modules=[moduleAt('a','a','core'),moduleAt('b','b','core'),moduleAt('c','c','core')];
    const settings=config({policies:['required-module-files'],requiredModuleFiles:['README.md']});
    const {list,read}=forbiddenIO;
    const report=await acquireAndCheckArchitecture(settings,'.',modules,catalogue,{list,read,
        inspectFile:async(_root,file)=>{
            if(file==='a/README.md')return errors('access denied: '+file);
            if(file==='b/README.md')throw Error('unavailable');
            return value(false);
        }},new Map());
    assert.deepEqual(report.violations.map(v=>[v.module,v.code]),[
        ['a','acquisition-failed'],['b','acquisition-failed'],['c','missing-module-file']
    ]);
    const measured=architectureMeasurements(report,modules,catalogue.keys()).architecture?.['required-module-files'];
    assert.equal(measured?.values.core,1);
    assert.deepEqual(measured?.errors?.length,2);
    assert.match(measured?.errors?.join(' ')??'',/access denied.*unavailable/);
    const unavailable=await acquireAndCheckArchitecture(settings,'.',modules,catalogue,{list,read},new Map());
    assert.ok(unavailable.violations.every(v=>v.code==='acquisition-failed'));
    const pure=evaluateArchitecture(settings,modules,catalogue,new Map());
    assert.equal(pure.violations.length,modules.length);
    assert.ok(pure.violations.every(v=>v.code==='acquisition-failed'));
});
