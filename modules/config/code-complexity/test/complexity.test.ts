import {test} from 'node:test';
import assert from 'node:assert/strict';
import {errors,value} from '@laoban/errors';
import {acquireComplexity,complexityMeasurements,groupComplexity,summarizeComplexity,lengthThresholds} from '../src';
import type {ComplexityEvidence,MeasuredFile} from '../src';
import type {ComplexityLanguage,FunctionComplexity} from '@laoban/source-analysis';

const fn=(lines:number,react=false):FunctionComplexity=>({name:'f',line:1,column:1,endLine:lines,lines,react,ifStatements:0,switchStatements:0});
const file=(lines:number,functions:FunctionComplexity[],category:MeasuredFile['category']='production'):MeasuredFile=>({
    file:'m/a.ts',module:'m',component:'core',category,lines,functions,ifStatements:3,switchStatements:1,branches:[]
});
const modules=[{name:'m',directory:'m',component:'core',language:'test'}];
test('thresholds are exclusive, React uses its own threshold and bands count all functions',()=>{
    const files=[file(300,[fn(10),fn(11),fn(30,true),fn(31,true)]),file(301,[fn(101),fn(51)])];
    assert.deepEqual(summarizeComplexity(files),{
        files:2,functions:6,reactFunctions:2,lines:601,
        metrics:{'if-statements':6,'switch-statements':2,'file-length':1,'function-length':3,'react-function-length':1},
        functionBands:[1,1,1,1,1,1],fileBands:[0,0,1,1,0]
    });
});

test('only disjoint additive component/category counts are published; errors block publication',()=>{
    const evidence:ComplexityEvidence={thresholds:lengthThresholds,files:[file(1,[]),file(1,[],'test')],errors:[],warnings:[]};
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
