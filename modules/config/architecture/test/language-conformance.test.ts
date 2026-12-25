import {test} from 'node:test';
import assert from 'node:assert/strict';
import {value,errors,isValue} from '@laoban/errors';
import {evaluateMetrics,updateRatchets} from '@laoban/quality-metrics';
import type {MetricsConfig} from '@laoban/quality-metrics';
import {acquireAndCheckArchitecture,architectureMeasurements,architectureMetricDefinitions,parseArchitectureConfig} from '../src';
import type {ArchitectureModule,ArchitectureSources,LanguageAcquirer,Policy,PolicyConfig} from '../src';

const moduleFor=(name:string,language:string,component='core',directory=name):ArchitectureModule=>({
    name,language,component,directory,file:directory+'/module.laoban.yaml',authored:{},links:[]
});
const config=(...policies:Policy[]):PolicyConfig=>{
    const parsed=parseArchitectureConfig({policies});
    if(!isValue(parsed))throw Error(parsed.errors.join('\n'));
    return parsed.value;
};
const sourcesFor=(files:readonly string[]):ArchitectureSources=>({
    list:async()=>value(files),
    read:async()=>assert.fail('File-only policy must not read source')
});
const adapter:(nonConformingSourceFile:(file:string)=>boolean)=>LanguageAcquirer=nonConformingSourceFile=>({
    nonConformingSourceFile,
    sourceFile:()=>assert.fail('File-only policy must not select production sources'),
    dependencies:()=>assert.fail('File-only policy must not read dependencies'),
    source:()=>assert.fail('File-only policy must not analyse source')
});

test('language adapters own path classification; tests and nested modules have exactly one owner',async()=>{
    const parent=moduleFor('parent','alpha','core','a');
    const child=moduleFor('child','beta','other','a/nested');
    const languages=new Map([['alpha',adapter(f=>f.endsWith('.beta'))],['beta',adapter(f=>f.endsWith('.alpha'))]]);
    const source=sourcesFor(['a/test/x.beta','a/test/x.beta','a/ok.alpha','a/nested/test/x.alpha','a/nested/ok.beta','unowned.beta']);
    const report=await acquireAndCheckArchitecture(config('language-conformance'),'.',[parent,child],new Map(),source,languages);
    assert.deepEqual(report.violations,[
        {policy:'language-conformance',code:'non-conforming-source',module:'parent',file:'a/test/x.beta',message:'Source file does not conform to module language alpha'},
        {policy:'language-conformance',code:'non-conforming-source',module:'child',file:'a/nested/test/x.alpha',message:'Source file does not conform to module language beta'}
    ]);
    assert.deepEqual(architectureMeasurements(report,[parent,child],['clean']).architecture?.['language-conformance']?.values,
        {'@workspace':0,clean:0,core:1,other:1});
    const disabled=await acquireAndCheckArchitecture(config(),'.',[parent,child],new Map(),{
        list:async()=>assert.fail('No enabled policy'),read:source.read
    },languages);
    assert.deepEqual(disabled.violations,[]);
});

test('a missing classifier or incomplete listing cannot initialise a ratchet as zero',async()=>{
    const mod=moduleFor('a','alpha');
    const langs=new Map<string,LanguageAcquirer>([['alpha',{
        sourceFile:()=>false,dependencies:()=>value([]),source:()=>value({classes:[],imports:[]})
    }]]);
    const report=await acquireAndCheckArchitecture(config('language-conformance'),'.',[mod],new Map(),sourcesFor([]),langs);
    assert.deepEqual(report.violations,[{
        policy:'language-conformance',code:'acquisition-failed',message:'No language conformance acquisition for language alpha',
        module:'a',file:'a/module.laoban.yaml'
    }]);
    const initial:MetricsConfig={architecture:{'language-conformance':{enforcement:'ratchet'}}};
    const measured=architectureMeasurements(report,[mod],[]);
    assert.equal(evaluateMetrics(initial,architectureMetricDefinitions,measured)[0]?.status,'error');
    const rejected=updateRatchets(initial,architectureMetricDefinitions,measured,'initial');
    if(isValue(rejected))assert.fail('Incomplete observation initialised ratchet');
    assert.deepEqual(rejected.errors,
        ['architecture.language-conformance: No language conformance acquisition for language alpha']);
    const failedList=await acquireAndCheckArchitecture(config('language-conformance'),'.',[mod],new Map(),{
        ...sourcesFor([]),list:async()=>errors('Cannot list files')
    },new Map([['alpha',adapter(()=>false)]]));
    assert.deepEqual(failedList.violations,[{policy:'language-conformance',code:'acquisition-failed',message:'Cannot list files'}]);
});

test('conformance and source policies have separate acquisition scopes and share normal ratchet enforcement',async()=>{
    const mod=moduleFor('a','alpha');
    const langs=new Map<string,LanguageAcquirer>([['alpha',{
        nonConformingSourceFile:f=>f.endsWith('.beta'),
        sourceFile:f=>f.startsWith('src/'),
        dependencies:()=>value([]),
        source:()=>value({classes:[],imports:[]})
    }]]);
    const measure=async(files:readonly string[])=>{
        const report=await acquireAndCheckArchitecture(config('language-conformance','no-classes'),'.',[mod],new Map(),{
            list:async()=>value(files),
            read:async(_root,file)=>{
                assert.equal(file,'a/src/index.alpha');
                return errors('Cannot read production source');
            }
        },langs);
        const measurements=architectureMeasurements(report,[mod],[]);
        assert.deepEqual(measurements.architecture?.['no-classes']?.errors,['Cannot read production source']);
        assert.equal(measurements.architecture?.['language-conformance']?.errors,undefined);
        return measurements;
    };
    const initial:MetricsConfig={architecture:{'language-conformance':{enforcement:'ratchet'}}};
    const baseline=await measure(['a/src/index.alpha','a/test/one.beta']);
    const result=updateRatchets(initial,architectureMetricDefinitions,baseline,'initial');
    if(!isValue(result))throw Error(result.errors.join('\n'));
    assert.deepEqual(result.value.config.architecture?.['language-conformance']?.values,{'@workspace':0,core:1});
    assert.equal(evaluateMetrics(result.value.config,architectureMetricDefinitions,baseline).find(d=>d.scope==='core')?.status,'warning');
    const regression=await measure(['a/src/index.alpha','a/test/one.beta','a/test/two.beta']);
    assert.equal(evaluateMetrics(result.value.config,architectureMetricDefinitions,regression).find(d=>d.scope==='core')?.status,'error');
    const fixed=await measure(['a/src/index.alpha','a/test/one.alpha']);
    const tightened=updateRatchets(result.value.config,architectureMetricDefinitions,fixed,'tighten');
    if(!isValue(tightened))throw Error(tightened.errors.join('\n'));
    assert.deepEqual(tightened.value.config.architecture?.['language-conformance']?.values,{'@workspace':0,core:0});
    assert.equal(evaluateMetrics(tightened.value.config,architectureMetricDefinitions,fixed).find(d=>d.scope==='core')?.status,'pass');
});
