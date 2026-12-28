import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {legacyProjectInputs,projectConfigurationDocument,validateProjectConversion} from '../src/migration-project-rules';
import type {ProjectConversionEvidence} from '../src/migration-project-rules';
import type {MigrationPair,MigrationFile,MigrationDiagnostic} from '../src/migration-evidence';

const file=(state:MigrationFile['state']):MigrationFile=>({path:'descriptor',state});
const both:MigrationPair={legacy:file('valid'),current:file('valid'),state:'both'};
const good:ProjectConversionEvidence={project:both,version:both,modules:[],legacyParents:[],diagnostics:[]};
const error=(code:string):MigrationDiagnostic=>({severity:'error',code,path:'path',message:'message'});

test('conversion preflight retains first-error precedence across independent inventory requirements',()=>{
    const cases:readonly [Partial<ProjectConversionEvidence>,string][]=[
        [{project:{...both,legacy:file('missing')}},'Project conversion requires a valid legacy laoban.json'],
        [{legacyParents:[{from:'a',reference:'b',state:'unresolved'}]},'Cannot resolve legacy configuration parents; see migration status --full'],
        [{project:{...both,state:'conflict'}},'Invalid or conflicting project configuration; see migration status --full'],
        [{modules:[{...both,directory:'a',state:'legacy-only'}]},'Convert all valid legacy module descriptors before project configuration'],
        [{diagnostics:[error('duplicate-legacy-module')]},'Invalid or incomplete module inventory; see migration status --full'],
        [{version:{...both,state:'legacy-only'}},'Convert the legacy version before project configuration']
    ];
    for(const [i,[patch,message]] of cases.entries()){
        const remaining=Object.assign({},...cases.slice(i+1).map(([p])=>p));
        // The first case and third case share the project field: preserve the first.
        assert.throws(()=>validateProjectConversion({...good,...remaining,...patch}),{message});
    }
    assert.doesNotThrow(()=>validateProjectConversion(good));
});

test('inventory allows new-only modules and nonblocking diagnostics but still refuses invalid descriptors',()=>{
    assert.doesNotThrow(()=>validateProjectConversion({...good,modules:[{directory:'a',state:'new-only',legacy:file('missing'),current:file('valid')}],
        diagnostics:[error('invalid-legacy-template'),{...error('scan-failed'),severity:'warning'}],
        legacyParents:[{from:'a',reference:'b',state:'bundled'}]}));
    assert.throws(()=>validateProjectConversion({...good,modules:[{...both,directory:'b',legacy:file('missing'),state:'invalid'}]}),
        {message:'Convert all valid legacy module descriptors before project configuration'});
    for(const code of ['scan-failed','duplicate-legacy-module','duplicate-current-module','unknown-legacy-template'])
        assert.throws(()=>validateProjectConversion({...good,diagnostics:[error(code)]}),{message:'Invalid or incomplete module inventory; see migration status --full'});
});

test('configuration field validation preserves original priority and null semantics',()=>{
    const cases:readonly [DocumentObject,string][]=[
        [{properties:null,scripts:null,packageManager:false},'properties: expected object'],
        [{scripts:null,packageManager:false},'scripts: expected object'],
        [{packageManager:false,versionFile:'custom',properties:{testRunner:'bad'}},'Invalid legacy packageManager'],
        [{packageManager:'a b'},'Invalid legacy packageManager'],
        [{versionFile:'custom',properties:{testRunner:'bad'}},'Custom legacy versionFile requires manual migration'],
        [{properties:{testRunner:'bad'},defaultEnv:null},'testRunner must be node or jest'],
        [{defaultEnv:null},'defaultEnv: expected object']
    ];
    for(const [doc,message] of cases)assert.throws(()=>legacyProjectInputs(doc,undefined,true),{message});
    assert.equal(legacyProjectInputs({packageManager:null},undefined,true).legacyManager,'yarn');
    for(const versionFile of ['version.txt','${laobanDirectory}/version.txt'])
        assert.equal(legacyProjectInputs({versionFile},undefined,true).runner,'node');
});

test('test runner precedence remains explicit option, property, Jest presence, Node default',()=>{
    const cases:readonly [DocumentValue|undefined,DocumentValue|undefined,string|undefined,string][]=[
        [undefined,undefined,undefined,'node'],
        [undefined,false,undefined,'jest'],
        [undefined,null,undefined,'jest'],
        [null,0,undefined,'jest'],
        ['node',true,undefined,'node'],
        ['jest',undefined,undefined,'jest'],
        ['bad',true,'node','node'],
        ['node',undefined,'jest','jest']
    ];
    for(const [testRunner,jest,option,expected] of cases){
        const properties={...(testRunner===undefined?{}:{testRunner}),...(jest===undefined?{}:{jest})};
        assert.equal(legacyProjectInputs({properties},option,true).runner,expected);
    }
    assert.throws(()=>legacyProjectInputs({},'',true),{message:'testRunner must be node or jest'});
});

test('warnings remain ordered, reveal field names rather than values and preserve follow-up variant',()=>{
    const legacy:DocumentObject={packageManager:'yarn',throttle:0,defaultEnv:{Z:'private',A:'private'},customZ:'private',customA:'private',
        profile:false,status:null,log:{secret:'private'},properties:{packageManager:'npm'}};
    const inputs=legacyProjectInputs(legacy,undefined,true);
    assert.deepEqual(inputs.warnings,[
        'Legacy packageManager yarn is replaced by pnpm in V2 workflows. Run admin migration package-manager and review the lockfile before running them.',
        'V2 internal dependency links use workspace:*; external dependency versions remain in properties.',
        'Legacy throttle not migrated; V2 uses machine-local config.yaml localWorkers.',
        'Legacy defaultEnv.A not migrated; configure the environment separately.',
        'Legacy defaultEnv.Z not migrated; configure the environment separately.',
        'Legacy configuration field customA not migrated; review manually.',
        'Legacy configuration field customZ not migrated; review manually.',
        'Legacy log setting not migrated; V2 uses its own session reporting.',
        'Legacy status setting not migrated; V2 uses its own session reporting.',
        'Legacy profile setting not migrated; V2 uses its own session reporting.'
    ]);
    assert.ok(!JSON.stringify(inputs.warnings).includes('private'));
    assert.deepEqual(legacyProjectInputs(legacy,undefined,false).warnings,[
        'Legacy packageManager yarn is replaced by pnpm in V2 workflows. Review the lockfile and retained package manager settings.',...inputs.warnings.slice(1)
    ]);
    assert.deepEqual(legacyProjectInputs({packageManager:'pnpm',properties:{workspaceDependencyVersion:'workspace:*'}},undefined,true).warnings,[]);
});

test('proposed root document is built from retained inputs and translations without mutating them',()=>{
    const legacy=Object.freeze({name:'demo',description:'Legacy',properties:Object.freeze({packageManager:'yarn',external:'1.2.3',jest:false})});
    const inputs=legacyProjectInputs(legacy,undefined,true);
    const bundlePaths=['.laoban/bundles/common.yaml','.laoban/bundles/jest.yaml'];
    const translation={selected:['custom'],migrated:{custom:{description:'custom',script:[{command:'echo ok'}]}}};
    assert.deepEqual(projectConfigurationDocument(inputs,'templates2',['node'],bundlePaths,translation),{
        document:{name:'demo',description:'Legacy',templates:'templates2',parents:['bundles/common','bundles/jest'],
            properties:{packageManager:'pnpm',external:'1.2.3',jest:false,testRunner:'jest'},scripts:translation.migrated},
        warnings:['Legacy properties.packageManager replaced by pnpm for V2 workflows.']
    });
    assert.deepEqual(legacy.properties,{packageManager:'yarn',external:'1.2.3',jest:false});
    const sparse=projectConfigurationDocument(legacyProjectInputs({},undefined,true),'templates',[],[],{selected:[],migrated:{}});
    assert.deepEqual(sparse,{document:{parents:[],properties:{packageManager:'pnpm',testRunner:'node'}},warnings:[]});
});
