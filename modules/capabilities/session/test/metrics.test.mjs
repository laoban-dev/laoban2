import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {metricRows,metricTotals,latestMetricSession}=require('../src');
const make=(instance,module,metrics,extra={})=>({
    schemaVersion:1,session:'s2',instance,invocation:'check',script:'test',step:1,directory:module??'.',
    attribution:{project:'workspace',module,component:null},finishedAt:'2026-12-24T10:00:00.1Z',
    succeeded:true,exitCode:0,errors:[],warnings:[],...(metrics===undefined?{}:{metrics}),...extra
});
const profile=(r,durationNs)=>({...r,durationNs});
const a=make('a','a',{tests:2,passed:2,suites:1});
const b=make('b','b',{tests:3,passed:2,failed:1,suites:2},{succeeded:false});
const execution=make('exec',null,undefined);
const workspace=make('ws',null,{tests:5,passed:4,failed:1});
const stale=make('old','old',{tests:999},{session:'s1'});
const other=make('compile','a',{files:8},{script:'compile'});
const records=[a,b,execution,workspace,stale,other];
const profiles=[profile(a,30),profile(b,50),profile(execution,60),profile(workspace,60),profile(stale,100),profile(other,10)];
function* permutations(xs){
    if(!xs.length){yield [];return;}
    for(let i=0;i<xs.length;i++)for(const tail of permutations(xs.filter((_,j)=>i!==j)))yield [xs[i],...tail];
}
test('metrics join is permutation invariant, session exact, and scope/script totals never double count',()=>{
    const expected=metricRows('s2',records,profiles);
    assert.equal(expected.length,5);
    const totals=metricTotals(expected);
    assert.deepEqual(totals.find(r=>r.script==='test'&&r.scope==='module'),{
        script:'test',scope:'module',rows:2,metrics:{tests:5,passed:4,failed:1,suites:3},durationNs:80n});
    assert.deepEqual(totals.find(r=>r.scope==='workspace'),{
        script:'test',scope:'workspace',rows:1,metrics:{tests:5,passed:4,failed:1},durationNs:60n});
    assert.equal(expected.find(r=>r.kind==='execution').durationNs,60n);
    assert.equal(expected.find(r=>r.directory==='b').succeeded,false);
    assert.equal(expected.some(r=>r.directory==='old'),false);
    for(const permutation of permutations(records)){
        const rows=metricRows('s2',permutation,[...profiles].reverse());
        assert.deepEqual(rows,expected);assert.deepEqual(metricTotals(rows),totals);
    }
    assert.equal(records[0],a);
});
test('repeated observations sum counts and exact large times; absent metrics and incomplete identity remain unknown',()=>{
    const repeat=make('repeat','a',{tests:4,failed:0,extra:9},{step:2});
    const first=profile(a,Number.MAX_SAFE_INTEGER),second=profile(repeat,Number.MAX_SAFE_INTEGER);
    const row=metricRows('s2',[a,repeat],[first,second])[0];
    assert.equal(row.attempts,2);assert.deepEqual(row.metrics,{tests:6,passed:2,suites:1,failed:0,extra:9});
    assert.equal(row.durationNs,BigInt(Number.MAX_SAFE_INTEGER)*2n);
    for(const mismatch of [{session:'s1'},{step:1},{directory:'elsewhere'},{attribution:{...repeat.attribution,project:'wrong'}}]){
        const rows=metricRows('s2',[a,repeat],[first,{...second,...mismatch}]);
        assert.equal(rows[0].durationNs,null);assert.equal(metricTotals(rows)[0].durationNs,null);
    }
    assert.deepEqual(metricRows('none',[a],[first]),[]);
    assert.deepEqual(metricRows('s2',[a],[first])[0].metrics,{tests:2,passed:2,suites:1});
});
test('latest metrics session is determined by observation time with exact tie handling, not per module',()=>{
    assert.equal(latestMetricSession([]),undefined);
    assert.equal(latestMetricSession([a,{...stale,finishedAt:'2026-12-24T10:00:00.10001Z'}]),'s1');
    assert.equal(latestMetricSession([a,{...stale,finishedAt:'2026-12-24T10:00:00.100Z'}]),'s2');
    assert.equal(latestMetricSession([stale,a]),'s2');
});

test('workspace metric row measures one elapsed span, retains module totals and missing timings remain unknown',()=>{
    const first=make('one',null,undefined,{workspaceStep:'step'}),second=make('two',null,undefined,{workspaceStep:'step'});
    const p1={...profile(first,40),startedNs:10},p2={...profile(second,50),startedNs:20};
    const rows=metricRows('s2',[first,second,a,b],[p1,p2,profile(a,30),profile(b,50)]);
    const ws=rows.find(r=>r.kind==='execution');
    assert.equal(ws.durationNs,60n);assert.equal(ws.attempts,2);
    assert.equal(metricTotals(rows).find(r=>r.scope==='module').durationNs,80n);
    assert.equal(metricRows('s2',[first,second],[p1])[0].durationNs,null);
    assert.equal(metricRows('s2',[first,{...second,succeeded:false}],[p1,p2])[0].succeeded,false);
    assert.equal(metricRows('s2',[first,second],[p1,p2])[0].durationNs,60n);
});
