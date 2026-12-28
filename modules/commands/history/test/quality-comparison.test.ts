import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareQualityCounts} from '../src/quality-comparison';
import type {StatusRecord} from '@laoban/session';

const id=(n:number)=>'2026-12-27-'+String(n).padStart(3,'0')+'-check';
const at=(n:number)=>'2026-12-27T00:00:'+String(n).padStart(2,'0')+'.000Z';
const git=(letter:string,dirty=false)=>({kind:'repository',commitSha:letter.repeat(40),commitMessage:'Commit '+letter,dirty,changedFiles:dirty?['src/a.ts']:[]});
const counts=(branches:number,lines:number)=>({
    'complexity.if-statements.production:core':branches,
    'complexity-size.lines.production:core':lines
});
const metric='complexity.if-statements.production:core';

test('comparison distinguishes measured zero, missing metrics and zero denominators; totals are display-only',()=>{
    const before={...counts(4,20),'complexity.function-length.production:core':0};
    const after={...counts(5,50),'complexity.switch-statements.production:core':0,
        'complexity.function-length.production:core':0,'complexity-size.ordinary-functions.production:core':0};
    const result=compareQualityCounts(before,after);
    assert.deepEqual(result.counts.find(r=>r.metric===metric),{metric,previous:4,current:5,delta:1});
    assert.deepEqual(result.rates.find(r=>r.metric===metric+' /100 lines'),{metric:metric+' /100 lines',previous:20,current:10,delta:-10});
    assert.deepEqual(result.counts.find(r=>r.metric==='complexity.switch-statements.production:core')?.previous,null);
    assert.equal(result.rates.find(r=>r.metric==='complexity.function-length.production:core %')?.current,null);
    assert.equal(result.counts.find(r=>r.metric==='complexity.if-statements.production:@workspace-total')?.delta,1);
    const changed=compareQualityCounts(before,{...after,'complexity.if-statements.production:new':2});
    assert.equal(changed.counts.some(r=>r.metric==='complexity.if-statements.production:@workspace-total'),false);
});

test('cyclomatic excess comparisons derive rates from all functions and treat absent old evidence as missing',()=>{
    const key='complexity.cyclomatic-complexity.production:core';
    const size='complexity-size.functions.production:core';
    const before={[key]:20,[size]:100};
    const after={[key]:12,[size]:120};
    const result=compareQualityCounts(before,after);
    assert.deepEqual(result.counts.find(r=>r.metric===key),{metric:key,previous:20,current:12,delta:-8});
    assert.deepEqual(result.rates.find(r=>r.metric===key+' /100 functions'),
        {metric:key+' /100 functions',previous:20,current:10,delta:-10});
    const absent=compareQualityCounts({[size]:100},after);
    assert.deepEqual(absent.counts.find(r=>r.metric===key),{metric:key,previous:null,current:12,delta:null});
    assert.deepEqual(absent.rates.find(r=>r.metric===key+' /100 functions'),
        {metric:key+' /100 functions',previous:null,current:10,delta:null});
});

interface CliResult {code:number;stdout:string;stderr:string}
const {runHistory}=require('../test-support/history-fixture.mjs') as {
    runHistory:(root:string,args:readonly string[])=>Promise<CliResult>;
};
test('CLI chooses previous distinct successful clean revision, uses child invocation identity, and permits explicit unverified comparison',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-quality-comparison-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const config=join(root,'.laoban');
    await mkdir(join(config,'status'),{recursive:true});await writeFile(join(config,'laoban.yaml'),'name: fixture\n');
    const records:StatusRecord[]=[];
    const writeSession=async(n:number,letter:string,opts:{dirty?:boolean;failed?:boolean;child?:boolean;end?:string;duplicate?:boolean}={})=>{
        const session=id(n),directory=join(config,'sessions',session),snapshot=git(letter,opts.dirty);
        await mkdir(directory,{recursive:true});
        const meta={schema:1,session,started:at(n),invocation:{metadata:{git:opts.child?git('f'):snapshot}}};
        const result={schema:1,session,completed:at(n),succeeded:!opts.failed,commandsSucceeded:!opts.failed,evidenceSucceeded:true,
            completionMetadata:{git:git(opts.end??letter,opts.dirty)}};
        await writeFile(join(directory,'session.json'),JSON.stringify(meta));
        await writeFile(join(directory,'result.json'),JSON.stringify(result));
        const invocationId='001-check';
        if(opts.child){
            const child=join(directory,'invocations',invocationId);await mkdir(child,{recursive:true});
            await writeFile(join(child,'invocation.json'),JSON.stringify({...meta,invocationId,invocation:{metadata:{git:snapshot}}}));
            const {completionMetadata:_omitted,...childResult}=result;
            await writeFile(join(child,'result.json'),JSON.stringify({...childResult,invocationId}));
        }
        const record:StatusRecord={schemaVersion:1,session,instance:'report',invocation:'check',script:'qualityCheck',step:1,directory:'.',
            ...(opts.child?{invocationId}:{}),attribution:{project:'fixture',module:null,component:null},
            finishedAt:at(n),succeeded:true,exitCode:0,errors:[],warnings:[],metrics:counts(n,10*n)};
        records.push(record);
        if(opts.duplicate)records.push({...record,instance:'duplicate'});
    };
    await writeSession(1,'a',{child:true});
    await writeSession(2,'b',{failed:true});
    await writeSession(3,'c',{dirty:true});
    await writeSession(4,'d',{end:'e'});
    await writeSession(5,'e',{duplicate:true});
    await writeSession(6,'f');
    await writeSession(7,'f',{child:true});
    await writeFile(join(config,'status','quality.jsonl'),records.map(r=>JSON.stringify(r)).join('\n')+'\n');
    const run=(...args:string[])=>runHistory(root,['metrics','--compare',...args]);
    const live=await run('--json');assert.equal(live.code,0,live.stderr);
    const report=JSON.parse(live.stdout) as {current:{session:string;verifiedRevision:string};previous:{session:string;verifiedRevision:string};counts:{metric:string;delta:number}[]};
    assert.equal(report.current.session,id(7));
    assert.equal(report.current.verifiedRevision,'f'.repeat(40));
    assert.equal(report.previous.session,id(1));
    assert.equal(report.previous.verifiedRevision,'a'.repeat(40));
    assert.equal(report.counts.find(r=>r.metric===metric)?.delta,6);
    const explicit=await run('--against',id(3));assert.equal(explicit.code,0,explicit.stderr);
    assert.match(explicit.stdout,/not verified/);assert.match(explicit.stdout,/\[dirty\]/);
    const ambiguous=await run('--against',id(5));assert.notEqual(ambiguous.code,0);
    const earliest=await run('--session',id(1),'--json');assert.equal(earliest.code,0,earliest.stderr);
    assert.equal(JSON.parse(earliest.stdout).previous,null);
    const invalid=await run('--component','core');assert.notEqual(invalid.code,0);
});
