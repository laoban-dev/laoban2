import {test} from 'node:test';
import assert from 'node:assert/strict';
import {errors,value} from '@laoban/errors';
import {acquireComplexity,complexityMeasurements,groupComplexity,summarizeComplexity,lengthThresholds,cyclomaticThreshold} from '../src';
import type {ComplexityEvidence,MeasuredFile} from '../src';
import type {ComplexityLanguage,FunctionComplexity} from '@laoban/source-analysis';

const fn=(lines:number,react=false,cyclomaticComplexity=1):FunctionComplexity=>({name:'f',line:1,column:1,endLine:lines,lines,react,cyclomaticComplexity,ifStatements:0,switchStatements:0});
const file=(lines:number,functions:FunctionComplexity[],category:MeasuredFile['category']='production'):MeasuredFile=>({
    file:'m/a.ts',module:'m',component:'core',category,lines,functions,ifStatements:3,switchStatements:1,branches:[]
});
const modules=[{name:'m',directory:'m',component:'core',language:'test'}];
test('thresholds are exclusive, React uses its own threshold and bands count all functions',()=>{
    const files=[file(300,[fn(10),fn(11),fn(30,true),fn(31,true)]),file(301,[fn(101),fn(51)])];
    assert.deepEqual(summarizeComplexity(files),{
        files:2,functions:6,reactFunctions:2,lines:601,cyclomaticOverThreshold:0,
        metrics:{'if-statements':6,'switch-statements':2,'file-length':1,'function-length':3,'react-function-length':1,'cyclomatic-complexity':0},
        functionBands:[1,1,1,1,1,1],fileBands:[0,0,1,1,0]
    });
});

test('cyclomatic debt is additive excess, not the offender count, with one threshold for all functions',()=>{
    const production=file(10,[fn(1,false,1),fn(1,false,10),fn(1,false,11),fn(1,true,25)]);
    const testFile=file(10,[fn(1,true,10),fn(1,false,12)],'test');
    const summary=summarizeComplexity([production,testFile]);
    assert.equal(summary.cyclomaticOverThreshold,3);
    assert.equal(summary.metrics['cyclomatic-complexity'],18);
    const improved=summarizeComplexity([file(10,[fn(1,false,1),fn(1,false,10),fn(1,false,11),fn(1,true,20)])]);
    assert.equal(improved.cyclomaticOverThreshold,2);
    assert.equal(improved.metrics['cyclomatic-complexity'],11);
    assert.equal(summarizeComplexity([file(1,[fn(1,false,10)])]).metrics['cyclomatic-complexity'],0);
    assert.equal(summarizeComplexity([]).metrics['cyclomatic-complexity'],0);
    const other={...file(1,[fn(1,false,30)]),component:'other',module:'other'};
    const evidence:ComplexityEvidence={thresholds:lengthThresholds,cyclomaticThreshold,files:[production,testFile,other],errors:[],warnings:[]};
    const measurements=complexityMeasurements(evidence,modules,['core','other','unused'],['cyclomatic-complexity']);
    assert.deepEqual(measurements,{'cyclomatic-complexity':{values:{
        'production:core':16,'production:other':20,'production:unused':0,'test:core':2,'test:other':0,'test:unused':0
    }}});
});

test('only disjoint additive component/category counts are published; errors block publication',()=>{
    const evidence:ComplexityEvidence={thresholds:lengthThresholds,cyclomaticThreshold,files:[file(1,[]),file(1,[],'test')],errors:[],warnings:[]};
    const measurements=complexityMeasurements(evidence,modules,['core','unused'],['if-statements']);
    assert.deepEqual(measurements,{'if-statements':{values:{'production:core':3,'production:unused':0,'test:core':3,'test:unused':0}}});
    assert.deepEqual(groupComplexity(evidence.files,f=>f.module,['m']).map(g=>g.summary.files),[1,1]);
    assert.deepEqual(complexityMeasurements({...evidence,errors:['bad']},modules,[],['if-statements'])['if-statements']?.errors,['bad']);
});

test('uses shared ownership, reads only classified paths once, preserves partial evidence and warnings',async()=>{
    const read:string[]=[];
    const language:ComplexityLanguage={
        classify:path=>path.endsWith('.ts')?'production':undefined,
        source:source=>value({...file(1,[]),file:source.file})
    };
    const result=await acquireComplexity('.',modules,{
        list:async()=>({...value(['m/a.ts','m/a.ts','m/b.ts','m/README.md','elsewhere/a.ts']),warnings:['list warning']}),
        read:async(_root,path)=>{read.push(path);return path==='m/b.ts'?errors('unreadable'):value({file:path,text:''});}
    },new Map([['test',language]]));
    assert.deepEqual(read,['m/a.ts','m/b.ts']);
    assert.equal(result.files.length,1);
    assert.deepEqual(result.errors,['m/b.ts: unreadable']);
    assert.deepEqual(result.warnings,['list warning']);
});
