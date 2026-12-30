import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow,isErrors} from '@laoban/errors';
import {acquireAndCheckArchitecture,architectureMeasurements,parseArchitectureConfig,evaluateArchitecture} from '../src';
import type {ArchitectureModule} from '../src';

const member=(name:string,component:string|null,role:string|null):ArchitectureModule=>({
    name,file:name+'/module.laoban.yaml',directory:name,component,role,language:null,resolved:{},links:[]
});
const defs=new Map([['core',{description:'A capability'}]]);
const members=[member('good','core','Portable'),member('unknown','oops','Typo'),member('missing',null,null)];
const settings={roles:['Portable','Infrastructure'],requireRole:true,requireComponent:true};
const sources={list:async()=>assert.fail('Metadata checks must not list sources'),read:async()=>assert.fail('Metadata checks must not read sources')};

test('membership is opt-in, language-independent and reports invalid and required missing values',async()=>{
    const config=valueOrThrow(parseArchitectureConfig({...settings,policies:['membership']}));
    const report=await acquireAndCheckArchitecture(config,'.',members,defs,sources,new Map());
    assert.deepEqual(report.violations.map(v=>[v.module,v.file,v.code]),[
        ['unknown','unknown/module.laoban.yaml','unknown-component'],['unknown','unknown/module.laoban.yaml','invalid-role'],
        ['missing','missing/module.laoban.yaml','unknown-component'],['missing','missing/module.laoban.yaml','invalid-role']
    ]);
    assert.match(report.violations[0]!.message,/Unknown component "oops".*unknown\/module[.]laoban[.]yaml.*[.]laoban\/components[.]yaml.*Allowed components: core/);
    assert.match(report.violations[1]!.message,/Typo.*unknown\/module[.]laoban[.]yaml.*Allowed roles: Portable, Infrastructure/);
    assert.match(report.violations[2]!.message,/Component membership required.*missing\/module[.]laoban[.]yaml.*Allowed components: core/);
    assert.match(report.violations[3]!.message,/Architectural role required.*missing\/module[.]laoban[.]yaml.*Allowed roles: Portable, Infrastructure/);
    assert.deepEqual(architectureMeasurements(report,members,defs.keys()).architecture?.membership?.values,
        {'@workspace':0,'@unassigned':2,core:0,oops:2});
    const disabled=valueOrThrow(parseArchitectureConfig(settings));
    assert.deepEqual(evaluateArchitecture(disabled,members,defs,new Map()).violations,[]);
});

test('optional roles and components, catalog validation and no duplicate component membership findings',()=>{
    const config=valueOrThrow(parseArchitectureConfig({roles:['Portable'],policies:['membership']}));
    assert.deepEqual(evaluateArchitecture(config,[members[2]!],defs,new Map()).violations,[]);
    for(const raw of [{roles:['Portable','Portable']},{requireRole:true,roles:[]},{roles:['']},{requireRole:true},{requireComponent:'yes'}])
        assert.ok(isErrors(parseArchitectureConfig(raw)));
    const both=valueOrThrow(parseArchitectureConfig({...settings,policies:['components','membership']}));
    const findings=evaluateArchitecture(both,members,new Map([['core',{dependsOn:[]}]]),new Map()).violations;
    assert.equal(findings.filter(v=>v.code==='unknown-component').length,2);
    assert.ok(findings.every(v=>v.policy==='membership'));
});

test('optional vocabulary, missing settings and invalid configuration are distinct from findings',()=>{
    const evaluate=(raw:unknown)=>evaluateArchitecture(valueOrThrow(parseArchitectureConfig(raw)),members,defs,new Map()).violations;
    assert.deepEqual(evaluate(undefined),[]);
    assert.deepEqual(evaluate(false),[]);
    assert.deepEqual(evaluate({policies:['membership']}).map(v=>v.code),['unknown-component']);
    assert.deepEqual(evaluate({policies:['membership'],roles:[]}).map(v=>v.code),['invalid-role','unknown-component','invalid-role']);
    for(const [raw,message] of [
        [{requireRole:true},/requireRole is true.*roles is not defined.*[.]laoban\/laoban[.]yaml/],
        [{requireRole:true,roles:[]},/requireRole is true.*roles is empty.*[.]laoban\/laoban[.]yaml/],
        [{roles:['portable','portable']},/duplicate role name "portable".*[.]laoban\/laoban[.]yaml/],
        [{roles:[' portable']},/invalid role name " portable".*[.]laoban\/laoban[.]yaml/],
        [{roles:[42]},/invalid role name 42.*[.]laoban\/laoban[.]yaml/],
        [{requireComponent:'yes'},/requireComponent: expected true or false.*[.]laoban\/laoban[.]yaml/]
    ] as const){
        const parsed=parseArchitectureConfig(raw);
        assert.ok(isErrors(parsed));assert.match(parsed.errors.join(' '),message);
    }
});
