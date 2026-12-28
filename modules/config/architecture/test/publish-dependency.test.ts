import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow} from '@laoban/errors';
import {evaluateMetrics} from '@laoban/quality-metrics';
import {acquireAndCheckArchitecture,architectureMeasurements,architectureMetricDefinitions,checkPublishDependencies,parseArchitectureConfig} from '../src';
import type {ArchitectureModule,DependencyFact} from '../src';

const moduleFor=(name:string,authored:unknown={},links:readonly DependencyFact[]=[],language:string|null='java'):ArchitectureModule=>({
    name,component:name,directory:name,file:name+'/module.laoban.yaml',language,authored,links
});
const policy=valueOrThrow(parseArchitectureConfig({policies:['publish-dependency']}));
const sources={
    list:async()=>assert.fail('Publication policy must not list source files'),
    read:async()=>assert.fail('Publication policy must not read source files')
};

test('publication defaults and strict boolean semantics match the publication guard',()=>{
    for(const authored of [{},{publish:true},{publish:false},{publish:null},{publish:'true'},{publish:1}]){
        const enabled=!Object.hasOwn(authored,'publish')||authored.publish===true;
        const source=moduleFor('source',authored,[{name:'target',scope:'production'}]);
        const target=moduleFor('target',{publish:false});
        assert.equal(checkPublishDependencies([source,target]).length,enabled?1:0);
        const consumer=moduleFor('consumer',{},[{name:'source',scope:'production'}]);
        assert.equal(checkPublishDependencies([consumer,moduleFor('source',authored)]).length,enabled?0:1);
    }
});

test('checks runtime and peer edges directly, not development-only links or transitive duplicates',()=>{
    const modules=[
        moduleFor('app',{},[{name:'library',scope:'production'},{name:'test-utils',scope:'development'}]),
        moduleFor('library',{publish:true},[{name:'private',scope:'production'},{name:'private',scope:'peer'}],'typescript'),
        moduleFor('private',{publish:false},[{name:'test-utils',scope:'production'},{name:'app',scope:'production'}],null),
        moduleFor('test-utils',{publish:false})
    ];
    const findings=checkPublishDependencies(modules);
    assert.deepEqual(findings.map(f=>[f.module,f.file,f.code,f.message]),[
        ['library','library/module.laoban.yaml','unpublished-dependency','library is publishable but depends on non-publishable private (production)'],
        ['library','library/module.laoban.yaml','unpublished-dependency','library is publishable but depends on non-publishable private (peer)']
    ]);
    assert.deepEqual(checkPublishDependencies([moduleFor('app',{},[{name:'library',scope:'production'}]),moduleFor('library')]),[]);
});

test('unresolved runtime links fail the policy independently of the components policy',()=>{
    const app=moduleFor('app',{},[{name:'missing',scope:'production'},{name:'dev',scope:'development'}]);
    assert.deepEqual(checkPublishDependencies([app]).map(f=>[f.code,f.message]),[['unknown-module','app -> missing (production)']]);
});

test('metadata-only acquisition across languages participates in the existing zero-target gate',async()=>{
    const modules=[moduleFor('app',{},[{name:'library',scope:'peer'}],'unknown-language'),moduleFor('library',{publish:false},[],null)];
    const report=await acquireAndCheckArchitecture(policy,'.',modules,new Map(),sources,new Map());
    assert.equal(report.violations.length,1);
    const measured=architectureMeasurements(report,modules,['clean']);
    assert.deepEqual(measured.architecture?.['publish-dependency']?.values,{'@workspace':0,app:1,library:0,clean:0});
    const settings={architecture:{'publish-dependency':{enforcement:'gate' as const}}};
    assert.equal(evaluateMetrics(settings,architectureMetricDefinitions,measured).find(d=>d.scope==='app')?.status,'error');
    const fixed=[modules[0]!,moduleFor('library')];
    const green=await acquireAndCheckArchitecture(policy,'.',fixed,new Map(),sources,new Map());
    assert.deepEqual(green.violations,[]);
    assert.ok(evaluateMetrics(settings,architectureMetricDefinitions,architectureMeasurements(green,fixed,[])).every(d=>d.status==='pass'));
    const disabled=await acquireAndCheckArchitecture({...policy,policies:[]},'.',modules,new Map(),sources,new Map());
    assert.deepEqual(disabled.violations,[]);
});
