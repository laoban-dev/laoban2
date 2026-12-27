import {test} from 'node:test';
import assert from 'node:assert/strict';
import {migrationPair,migrationCounts,migrationStatus,parentReferenceState,inspectedReferenceState,rootFileManagement,migrationFindings} from '../src/migration-evidence';
import type {MigrationFile,MigrationState,MigrationInventory} from '../src/migration-evidence';
import {validateLegacyConfig,validateLegacyModule} from '../src/migration-document-validation';

const states=['missing','valid','invalid'] as const;
const file=(state:MigrationFile['state'],path='descriptor'):MigrationFile=>({path,state});
test('pair classification exhausts both descriptor states and explicit conflict precedence',()=>{
    const ordinary:readonly (readonly MigrationState[])[]=[
        ['absent','new-only','invalid'],
        ['legacy-only','both','invalid'],
        ['invalid','invalid','invalid']
    ];
    const conflicting:readonly (readonly MigrationState[])[]=[
        ['conflict','conflict','invalid'],
        ['conflict','conflict','invalid'],
        ['invalid','invalid','invalid']
    ];
    for(const [i,legacy] of states.entries())for(const [j,current] of states.entries()){
        const a=file(legacy,'legacy'),b=file(current,'current');
        assert.deepEqual(migrationPair(a,b),{legacy:a,current:b,state:ordinary[i]![j]});
        assert.deepEqual(migrationPair(a,b,true),{legacy:a,current:b,state:conflicting[i]![j]});
    }
});
test('counts keep presence separate from validity and conflicts',()=>{
    const pairs=[
        migrationPair(file('missing'),file('missing')),
        migrationPair(file('valid'),file('missing')),
        migrationPair(file('missing'),file('valid')),
        migrationPair(file('valid'),file('valid')),
        migrationPair(file('invalid'),file('valid'),true),
        migrationPair(file('valid'),file('valid'),true)
    ];
    assert.deepEqual(migrationCounts(pairs),{legacy:4,current:4,both:1,legacyOnly:1,newOnly:1,invalid:1,conflict:1});
});
test('overall status preserves missing-root priority and treats invalid roots as present',()=>{
    const cases:readonly [boolean,boolean,boolean,boolean,MigrationInventory['status']][]=[
        [false,false,false,false,'partial'],[false,false,true,false,'partial'],
        [false,false,false,true,'partial'],[false,false,true,true,'partial'],
        [true,false,true,false,'not-started'],[true,false,true,true,'partial'],
        [false,true,false,true,'new-only'],[false,true,true,true,'partial'],
        [true,true,true,true,'in-progress']
    ];
    for(const [oldRoot,newRoot,anyOld,anyNew,status] of cases){
        for(const presentState of ['valid','invalid'] as const)
            assert.equal(migrationStatus({legacy:file(oldRoot?presentState:'missing'),current:file(newRoot?presentState:'missing'),anyOld,anyNew}),status);
    }
});
test('reference classification distinguishes missing from invalid and preserves source identity',()=>{
    for(const resolved of ['local','bundled'] as const){
        assert.equal(parentReferenceState('valid',resolved),resolved);
        assert.equal(parentReferenceState('invalid',resolved),'invalid');
        assert.equal(parentReferenceState('missing',resolved),'missing');
        for(const expected of ['file','directory'] as const){
            assert.equal(inspectedReferenceState(resolved,expected,expected),resolved);
            assert.equal(inspectedReferenceState(resolved,undefined,expected),'missing');
            assert.equal(inspectedReferenceState(resolved,expected==='file'?'directory':'file',expected),'invalid');
            assert.equal(inspectedReferenceState(resolved,'symlink',expected),'invalid');
        }
    }
});
test('managed root files take precedence over unresolved expressions, except when evidence is invalid',()=>{
    const files=[{target:'package.json',ownership:'managed'},{target:'${name}',ownership:'managed'},{target:'ignored',ownership:'sample'}];
    const ready={currentState:'valid' as const,workspaceLoaded:true,contextInvalid:false,files};
    assert.equal(rootFileManagement(ready,'package.json'),'managed');
    assert.equal(rootFileManagement(ready,'pnpm-workspace.yaml'),'unknown');
    assert.equal(rootFileManagement({...ready,files:[files[2]!]},'ignored'),'unmanaged');
    assert.equal(rootFileManagement({...ready,files:undefined},'package.json'),'unmanaged');
    assert.equal(rootFileManagement({...ready,workspaceLoaded:false},'package.json'),'unknown');
    assert.equal(rootFileManagement({...ready,contextInvalid:true},'package.json'),'unknown');
    assert.equal(rootFileManagement({...ready,currentState:'invalid'},'package.json'),'unknown');
    assert.equal(rootFileManagement({...ready,currentState:'missing',workspaceLoaded:false,files:undefined},'package.json'),'unmanaged');
});
test('legacy configuration rules accumulate independent findings in original order, including null',()=>{
    const doc={parents:[''],templates:[],scripts:null,properties:7,defaultEnv:false};
    assert.deepEqual(validateLegacyConfig('laoban.json',doc).map(d=>d.message),[
        'parents: expected list of non-empty reference strings','templates must be an object',
        'scripts must be an object','properties must be an object','defaultEnv must be an object'
    ]);
    assert.deepEqual(validateLegacyConfig('laoban.json',{templates:{},parents:[]}),[]);
});
test('legacy module rules accumulate identity, optional object and dependency errors without short circuiting',()=>{
    const doc={name:'x',template:'',packageJson:null,guards:[],links:42,devLinks:[false]};
    const findings=validateLegacyModule('m/package.details.json',doc);
    assert.deepEqual(findings.map(d=>d.message),[
        'Expected non-empty name and template','packageJson must be an object','guards must be an object',
        'm/package.details.json: $.links: expected an array of non-empty module names',
        'm/package.details.json: $.devLinks: expected an array of non-empty module names'
    ]);
    assert.ok(findings.every(d=>d.severity==='error'&&d.code==='invalid-legacy-module'&&d.path==='m/package.details.json'));
    assert.deepEqual(validateLegacyModule('m/package.details.json',{name:'x',template:'node',links:[]}),[]);
});
test('structured diagnostics preserve errors then warnings per check and never expose extras',()=>{
    assert.deepEqual(migrationFindings('code','path',{errors:['a','b'],warnings:['c'],extras:{private:'secret'}}),[
        {severity:'error',code:'code',path:'path',message:'a'},
        {severity:'error',code:'code',path:'path',message:'b'},
        {severity:'warning',code:'code',path:'path',message:'c'}
    ]);
    assert.deepEqual(migrationFindings('code','path',{value:1,warnings:['warning']}),[
        {severity:'warning',code:'code',path:'path',message:'warning'}
    ]);
});
