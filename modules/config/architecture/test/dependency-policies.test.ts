import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow,isErrors} from '@laoban/errors';
import {acquireAndCheckArchitecture,evaluateArchitecture,parseArchitectureConfig} from '../src';
import type {ArchitectureModule,DependencyFact,Policy} from '../src';

const member=(name:string,role:string|null,component='core',links:readonly DependencyFact[]=[]):ArchitectureModule=>
    ({name,file:name+'/module.laoban.yaml',directory:name,component,role,language:null,resolved:{},links});
const dep=(name:string,scope:DependencyFact['scope']='production'):DependencyFact=>({name,scope});
const roles=['portable','application','infrastructure','assembly','test'];
const roleDependencies={
    portable:['portable'],application:['portable','application'],
    infrastructure:['portable','application','infrastructure'],
    assembly:['portable','application','infrastructure','assembly'],
    test:['portable','application','infrastructure','assembly','test']
};
const roleConfig={roles,roleDependencies,policies:['role-dependency']};
const defs=new Map<string,unknown>([['core',{dependsOn:[]}],['other',{dependsOn:[]}]]);
const run=(raw:unknown,modules:readonly ArchitectureModule[],definitions=defs)=>
    evaluateArchitecture(valueOrThrow(parseArchitectureConfig(raw)),modules,definitions,new Map());

test('all 25 role pairs across every authored scope use the complete project matrix',()=>{
    const config=valueOrThrow(parseArchitectureConfig(roleConfig));
    for(const [i,from] of roles.entries())for(const [j,to] of roles.entries()){
        const links=[dep('target'),dep('target','peer'),dep('target','development')];
        const modules=[member('source',from,'core',links),member('target',to)];
        const violations=evaluateArchitecture(config,modules,defs,new Map()).violations;
        const expected=j<=i?[]:links.map(d=>({
            policy:'role-dependency',code:'forbidden-role-dependency',module:'source',file:'source/module.laoban.yaml',
            message:from+' source -> '+to+' target ('+d.scope+')'
        }));
        assert.deepEqual(violations,expected,from+' -> '+to);
    }
});

test('arbitrary roles and empty rows work without sources; membership owns missing and unknown roles',async()=>{
    const config=valueOrThrow(parseArchitectureConfig({roles:['client','Kernel'],requireRole:true,
        roleDependencies:{client:['Kernel'],Kernel:[]},policies:['role-dependency','membership']}));
    const modules=[member('a','Kernel','core',[dep('b'),dep('c'),dep('d')]),member('b','client'),
        member('c',null),member('d','typo')];
    const never={list:async()=>assert.fail('list'),read:async()=>assert.fail('read')};
    const report=await acquireAndCheckArchitecture(config,'.',modules,defs,never,new Map());
    assert.deepEqual(report.violations.map(v=>[v.policy,v.module,v.code]),[
        ['membership','c','invalid-role'],['membership','d','invalid-role'],['role-dependency','a','forbidden-role-dependency']
    ]);
    assert.deepEqual(run({...roleConfig,policies:[]},[member('a','portable','core',[dep('b')]),member('b','test')]).violations,[]);
});

test('invalid role matrices and component selectors fail before evaluation, even when disabled',()=>{
    const invalid=[
        {roleDependencies:null},{roleDependencies:[]},{roleDependencies:{portable:[]}},
        {roleDependencies:{...roleDependencies,typo:[]}},
        {roleDependencies:{...roleDependencies,portable:['typo']}},
        {roleDependencies:{...roleDependencies,portable:'portable'}},
        {roleDependencies:{...roleDependencies,portable:['portable','portable']}},
        {roleDependencies:{...roleDependencies,portable:[null]}},
        {roles:undefined},{componentGraph:null},{componentGraph:{typo:[]}},
        {componentGraph:{includeScopes:['runtime']}},{componentGraph:{excludeScopes:'peer'}},
        {componentGraph:{excludeRoles:['Test']}},{componentGraph:{excludeRoles:['test','test']}}
    ];
    for(const bad of invalid)assert.ok(isErrors(parseArchitectureConfig({...roleConfig,policies:[],...bad})),JSON.stringify(bad));
    assert.ok(isErrors(parseArchitectureConfig({policies:['role-dependency']})));
    assert.ok(isErrors(parseArchitectureConfig({roles:[],roleDependencies:{}})));
});

const componentConfig={roles,policies:['components']};
const selected=(componentGraph:unknown)=>({...componentConfig,componentGraph});
const codes=(raw:unknown,modules:readonly ArchitectureModule[],definitions=defs)=>run(raw,modules,definitions).violations.map(v=>v.code);

test('role exclusion drops both incident directions and the apparent component cycle, but not a production cycle',()=>{
    const modules=[
        member('core-source','portable','core',[dep('other-target')]),
        member('other-target','portable','other'),
        member('other-test','test','other',[dep('core-target')]),
        member('core-target','portable','core',[dep('other-test','development')])
    ];
    assert.deepEqual(codes(componentConfig,modules),[
        'forbidden-component-dependency','forbidden-component-dependency','forbidden-component-dependency','module-cycle','observed-component-cycle'
    ]);
    const production=selected({excludeRoles:['test']});
    assert.deepEqual(codes(production,modules),['forbidden-component-dependency','module-cycle']);
    const real=[...modules,member('other-production','portable','other',[dep('core-source')])];
    assert.ok(codes(production,real).includes('observed-component-cycle'));
});

test('scope inclusion and exclusion affect the same permission and observed-cycle graph',()=>{
    const modules=[member('a','portable','core',[dep('b'),dep('b','peer')]),
        member('b','portable','other',[dep('c','development')]),member('c','portable','core')];
    assert.deepEqual(codes(componentConfig,modules),codes(selected({}),modules));
    assert.deepEqual(codes(selected({includeScopes:['production','development']}),modules),[
        'forbidden-component-dependency','forbidden-component-dependency','observed-component-cycle'
    ]);
    assert.deepEqual(codes(selected({includeScopes:['production','development'],excludeScopes:['development']}),modules),['forbidden-component-dependency']);
    assert.deepEqual(codes(selected({excludeScopes:['production','development']}),modules),['forbidden-component-dependency']);
    assert.deepEqual(codes(selected({includeScopes:[]}),modules),[]);
});

test('exceptions remain exact, but excluded edges are not approved; validation and module cycles are never filtered',()=>{
    const definitions=new Map<string,unknown>([
        ['core',{dependsOn:['other','missing']}],
        ['other',{dependsOn:['core'],exceptions:[{from:'b',to:'a',why:'integration'}]}],
        ['empty',{dependsOn:[],exceptions:[{from:'x',to:'y'}]}]
    ]);
    const modules=[member('a','portable','core',[dep('b')]),member('b','test','other',[dep('a'),dep('missing','development')]),
        member('c','test','unknown')];
    const defaultReport=run(componentConfig,modules,definitions);
    assert.ok(defaultReport.violations.some(v=>v.code==='observed-component-cycle'));
    const report=run(selected({excludeRoles:['test'],excludeScopes:['development']}),modules,definitions);
    assert.deepEqual(report.violations.map(v=>v.code),[
        'unknown-component','invalid-component-exception','declared-component-cycle','unknown-component','unknown-module','module-cycle'
    ]);
    const exceptionDefs=new Map<string,unknown>([['core',{dependsOn:['other']}],
        ['other',{dependsOn:[],exceptions:[{from:'b',to:'a',why:'integration'}]}]]);
    assert.deepEqual(run(componentConfig,modules,exceptionDefs).exceptions.map(e=>e.name),['b -> a']);
    assert.deepEqual(run(selected({excludeRoles:['test']}),modules,exceptionDefs).exceptions,[]);
});

test('hexagonal keeps its exact three-role matrix, default behaviour role and development exemption',()=>{
    const hexRoles=[null,'adapter','composition'];
    const allowed=[[true,false,false],[true,false,false],[true,true,false]];
    for(const [i,from] of hexRoles.entries())for(const [j,to] of hexRoles.entries()){
        const modules=[member('a',from,'core',[dep('b'),dep('b','peer'),dep('b','development')]),member('b',to)];
        const report=run({policies:['hexagonal'] satisfies Policy[]},modules);
        assert.equal(report.violations.length,allowed[i]![j]?0:2);
        assert.ok(report.violations.every(v=>v.code==='forbidden-role-dependency'));
    }
    const unknown=run({policies:['hexagonal']},[member('a',null,'core',[dep('missing'),dep('b')]),member('b','invalid')]);
    assert.deepEqual(unknown.violations.map(v=>v.code),['invalid-role','unknown-module']);
});
