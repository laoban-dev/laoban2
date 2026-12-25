import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {groupHistory,statusHistory,profileHistory,recentHistory,failedHistory,failingModuleScripts,sampleStatus,statusColumns,statusRows,
    successfulProfiles,sampleWorkDuration,sampleDuration,summariseProfile,profileRows}=require('../src/index');
const s1='20261222-120000-first',s2='20261222-120001-second',s3='20261222-120002-third';
const time=seconds=>new Date(Date.UTC(2026,11,22,12,0,seconds)).toISOString();
const identity=(session,instance,directory,script,step)=>({session,instance,invocation:'check',script,step,directory,
    attribution:{project:'project',module:'owner',component:'component'}});
const status=(i,seconds,level)=>({...i,schemaVersion:1,finishedAt:time(seconds),succeeded:level!=='failed',
    exitCode:level==='failed'?7:0,errors:level==='failed'?['failed']:[],warnings:level==='passed'?[]:['warning']});
const profile=(r,durationNs)=>{
    const {succeeded,exitCode,errors,warnings,...common}=r;
    return {...common,durationNs};
};
const key=(directory,script)=>({directory,script});
const lookup=(series,k)=>series.find(e=>e.key.directory===k.directory&&e.key.script===k.script&&(k.step===undefined||e.key.step===k.step))?.samples;
const compile=key('a','compile'),testKey=key('b','test'),publish=key('b','publish');
const sessions=samples=>samples.map(s=>s.session);
const levels=samples=>samples.map(sampleStatus);
function* permutations(xs){
    if(xs.length===0){yield [];return;}
    for(const [i,x] of xs.entries())for(const ys of permutations(xs.filter((_,j)=>j!==i)))yield [x,...ys];
}
function projectionFixture(){
    return [
        status(identity(s1,'a1','a','compile',1),4,'passed'),
        status(identity(s1,'a2','a','compile',2),5,'failed'),
        status(identity(s3,'a1','a','compile',1),2,'warned'),
        status(identity(s2,'a1','a','compile',1),8,'passed'),
        status(identity(s1,'b1','b','test',1),6,'failed'),
        status(identity(s2,'b2','b','publish',1),6,'passed')
    ];
}
function profileFixture(){
    const statuses=[
        status(identity(s1,'a1','a','compile',1),1,'passed'),
        status(identity(s1,'a2','a','compile',2),2,'warned'),
        status(identity(s2,'a1','a','compile',1),3,'failed'),
        status(identity(s3,'a1','a','compile',1),4,'passed'),
        status(identity(s2,'b1','b','test',1),5,'passed')
    ];
    const profiles=statuses.map((r,i)=>profile(r,[40,60,20,200,300][i]));
    return {statuses,profiles};
}
const summary=(last,numerator,denominator,min,max,samples)=>({lastNs:BigInt(last),meanNs:{numerator:BigInt(numerator),denominator:BigInt(denominator)},minNs:BigInt(min),maxNs:BigInt(max),samples});
const getSummary=(series,k=compile)=>summariseProfile(lookup(series,k));

test('Haskell status projection: every permutation yields the same ordered series (720 permutations)',()=>{
    const records=projectionFixture(),series=statusHistory(records);
    for(const order of permutations(records))assert.deepEqual(statusHistory(order),series);
    const samples=lookup(series,compile);
    assert.deepEqual(sessions(samples),[s3,s1,s2]);
    assert.deepEqual(levels(samples),['warned','failed','passed']);
    assert.deepEqual(samples.map(s=>s.finishedAt),[time(2),time(5),time(8)]);
    assert.deepEqual(samples.map(s=>s.records.length),[1,2,1]);
    assert.deepEqual(samples[1].records,records.slice(0,2));
    assert.deepEqual(failedHistory(series).map(e=>e.key),[testKey]);
    const recent=recentHistory(2,series);
    assert.deepEqual(levels(lookup(recent,compile)),['failed','passed']);
    assert.ok(lookup(recent,publish));
    assert.deepEqual(statusColumns(series),['compile','publish','test']);
    const rows=statusRows(statusColumns(series),recentHistory(1,series));
    assert.deepEqual(rows.map(({directory,cells})=>[directory,cells.map(c=>c===null?null:levels(c))]),[
        ['a',[['passed'],null,null]],['b',[null,['passed'],['failed']]]
    ]);
    assert.deepEqual(statusRows([],statusHistory([])),[]);
    assert.deepEqual(recentHistory(0,series),[]);
    assert.deepEqual(recentHistory(-1,series),[]);
    assert.deepEqual(recentHistory(100,series),series);
    assert.throws(()=>recentHistory(1.5,series),/integer/);
    assert.deepEqual(sessions(lookup(statusHistory([{...records[3],finishedAt:time(2)},records[2]]),compile)),[s2,s3]);
});
test('profile projections: each recorded step, measured durations, recent sessions and ordering',()=>{
    const {statuses,profiles}=profileFixture();
    const series=profileHistory([...profiles].reverse()),statusSeries=statusHistory(statuses);
    const one={...compile,step:1},two={...compile,step:2},other={...testKey,step:1};
    assert.deepEqual(getSummary(series,one),summary(200,260,3,20,200,3));
    assert.deepEqual(getSummary(series,two),summary(60,60,1,60,60,1));
    assert.deepEqual(lookup(series,one).map(sampleDuration),[40n,20n,200n]);
    assert.deepEqual(getSummary(recentHistory(2,series),one),summary(200,110,1,20,200,2));
    for(const order of ['mean','last','max'])assert.deepEqual(profileRows(order,series).map(r=>r.key),[other,one,two]);
    assert.deepEqual(profileRows('min',series).map(r=>r.key),[other,two,one]);
    assert.deepEqual(profileRows('directory',series).map(r=>r.key),[one,two,other]);
    assert.deepEqual(getSummary(successfulProfiles(statusSeries,series),one),summary(200,120,1,40,200,2));
    assert.deepEqual(getSummary(successfulProfiles(statusSeries,series),two),summary(60,60,1,60,60,1));
    assert.deepEqual(getSummary(successfulProfiles(statusHistory(statuses.filter((_,i)=>i!==1)),series)),summary(200,200,1,200,200,1));
    assert.deepEqual(getSummary(successfulProfiles(statusSeries,profileHistory(profiles.filter((_,i)=>i===0||i===2||i===3)))),summary(200,200,1,200,200,1));
    assert.deepEqual(successfulProfiles(statusHistory([]),series),[]);
    assert.deepEqual(successfulProfiles(statusSeries,profileHistory([])),[]);
    assert.deepEqual(profileRows('mean',profileHistory([])),[]);
    for(const order of permutations(profiles))assert.deepEqual(profileHistory(order),series);
});
test('repeated overlapping attempts remain independent durations; cumulative work is explicit',()=>{
    const r=profileFixture().statuses[0],one={...compile,step:1};
    const runs=[profile({...r,directory:'.',finishedAt:time(4)},50e9),
        profile({...r,directory:'.',instance:'another',finishedAt:time(5)},18e9),
        profile({...r,directory:'.',instance:'other-step',step:2,finishedAt:time(6)},12e9)];
    const series=profileHistory(runs),workspace={...one,directory:'.'};
    assert.deepEqual(getSummary(series,workspace),summary(18e9,34e9,1,18e9,50e9,2));
    assert.equal(sampleWorkDuration(lookup(series,workspace)[0]),68_000_000_000n);
    assert.equal(sampleDuration,sampleWorkDuration);
    assert.deepEqual(getSummary(series,{...workspace,step:2}),summary(12e9,12e9,1,12e9,12e9,1));
    for(const order of permutations(runs))assert.deepEqual(profileRows('last',profileHistory(order)),profileRows('last',series));
    assert.deepEqual(profileHistory(series.flatMap(e=>e.samples.flatMap(s=>s.records))),series);
    const next=profile({...r,directory:'.',session:s2,finishedAt:time(7)},10e9);
    const later=profileHistory([...runs,next]);
    assert.deepEqual(getSummary(recentHistory(1,later),workspace),summary(10e9,10e9,1,10e9,10e9,1));
    assert.deepEqual(getSummary(later,workspace),summary(10e9,26e9,1,10e9,50e9,3));
});
test('exact measured means avoid overflow; cumulative work remains available and zero duration is valid',()=>{
    const {statuses}=profileFixture(),maximum=Number.MAX_SAFE_INTEGER;
    const huge=profileHistory([profile(statuses[0],maximum),profile({...statuses[0],instance:'second'},maximum)]);
    const exact=2n*BigInt(maximum);
    assert.equal(sampleDuration(lookup(huge,compile)[0]),exact);
    assert.deepEqual(getSummary(huge),summary(maximum,maximum,1,maximum,maximum,2));
    assert.deepEqual(getSummary(profileHistory([profile(statuses[0],0)])),summary(0,0,1,0,0,1));
});
test('times compare chronologically including sub-millisecond legacy precision, equivalent padded times and stable instance ties',()=>{
    const r=projectionFixture()[0],t='2026-12-22T12:00:00';
    const records=[
        {...r,session:s2,instance:'c',finishedAt:t+'.000002Z'},
        {...r,session:s1,instance:'b',finishedAt:t+'.0000010Z'},
        {...r,session:s1,instance:'a',finishedAt:t+'.000001Z'},
        {...r,session:s3,instance:'a',finishedAt:t+'Z'}
    ];
    const samples=lookup(statusHistory(records),compile);
    assert.deepEqual(sessions(samples),[s3,s1,s2]);
    assert.deepEqual(samples[1].records.map(r=>r.instance),['a','b']);
    assert.equal(samples[1].finishedAt,t+'.0000010Z');
    for(const order of permutations(records))assert.deepEqual(statusHistory(order),statusHistory(records));
    // Different representations of the same instant tie by session, not raw text.
    const tie=[{...r,session:s2,finishedAt:t+'.000Z'},{...r,session:s1,finishedAt:t+'Z'}];
    assert.deepEqual(sessions(lookup(statusHistory(tie),compile)),[s1,s2]);
});
test('correlation checks complete identity, not just session/instance; reordered fields and warnings remain valid',()=>{
    const {statuses,profiles}=profileFixture();
    const records=statuses.slice(0,2),timings=profiles.slice(0,2);
    const valid=profileHistory(timings);
    assert.deepEqual(successfulProfiles(statusHistory(records),valid),valid);
    for(const change of [
        {invocation:'other'},{step:9},{instance:'different'},{session:s2},{directory:'elsewhere'},{script:'test'},
        {attribution:{...identity(s1,'a','a','compile',1).attribution,project:'other'}},
        {attribution:{...records[0].attribution,module:null}},
        {attribution:{...records[0].attribution,component:'other'}},
        {attribution:undefined}
    ])assert.deepEqual(successfulProfiles(statusHistory(records),profileHistory([{...timings[0],...change},timings[1]])),[],JSON.stringify(change));
    const reordered={component:'component',module:'owner',project:'project'};
    assert.deepEqual(successfulProfiles(statusHistory(records),profileHistory([{...timings[0],attribution:reordered},timings[1]])).length,2);
    // Identity does not include finish time (correlation is not a timestamp join).
    assert.equal(successfulProfiles(statusHistory(records),profileHistory([{...timings[0],finishedAt:time(9)},timings[1]])).length,2);
    assert.deepEqual(successfulProfiles(statusHistory([records[0],records[0]]),profileHistory([timings[0],timings[0]])),[]);
    const {attribution,...legacyStatus}=records[0],{attribution:_,...legacyProfile}=timings[0];
    assert.deepEqual(successfulProfiles(statusHistory([legacyStatus]),profileHistory([legacyProfile])),profileHistory([legacyProfile]));
});
test('recent history composition, grouping preserves all records, structural keys cannot collide and inputs are unchanged',()=>{
    const records=projectionFixture().map(r=>Object.freeze(r));Object.freeze(records);
    const input=JSON.stringify(records);
    const grouped=groupHistory(records);
    for(let a=0;a<6;a++)for(let b=0;b<6;b++)assert.deepEqual(recentHistory(a,recentHistory(b,grouped)),recentHistory(Math.min(a,b),grouped));
    const flattened=grouped.flatMap(e=>e.samples.flatMap(s=>s.records));
    assert.deepEqual(new Set(flattened),new Set(records));assert.equal(flattened.length,records.length);
    assert.deepEqual(groupHistory(flattened),grouped);assert.equal(JSON.stringify(records),input);
    const r=records[0];
    const distinct=statusHistory([{...r,directory:'a/b',script:'c'},{...r,instance:'different',directory:'a',script:'b/c'}]);
    assert.equal(distinct.length,2);assert.deepEqual(distinct.map(e=>e.key),[key('a','b/c'),key('a/b','c')]);
});
test('profile sort uses exact means, all duration sort ties break by directory then script',()=>{
    const r=profileFixture().statuses[0],n=Number.MAX_SAFE_INTEGER;
    // Both means round to the same double. The larger exact mean must win.
    const ids=[s1,s2,s3,'20261222-120003-fourth'];
    const a=ids.map((session,i)=>profile({...r,directory:'a',session},i===3?n-1:n));
    const b=ids.map(session=>profile({...r,directory:'b',session},n));
    const series=profileHistory([...a,...b]);
    const rounded=k=>{const m=getSummary(series,key(k,'compile')).meanNs;return Number(m.numerator)/Number(m.denominator);};
    assert.equal(rounded('a'),rounded('b'));
    assert.deepEqual(profileRows('mean',series).map(e=>e.key.directory),['b','a']);
    const tied=profileHistory([profile({...r,directory:'b'},0),profile({...r,directory:'a',script:'z'},0),profile({...r,directory:'a',script:'a'},0)]);
    for(const order of ['directory','last','min','max','mean'])assert.deepEqual(profileRows(order,tied).map(e=>e.key),[key('a','a'),key('a','z'),key('b','compile')].map(k=>({...k,step:1})));
});

test('each profile order uses its own statistic; filter successful sessions before taking the latest',()=>{
    const r=profileFixture().statuses[0];
    const series=profileHistory([['a',100,1],['b',10,20],['c',15,55]].flatMap(([directory,first,second])=>[
        profile({...r,directory,session:s1,finishedAt:time(1)},first),
        profile({...r,directory,session:s2,finishedAt:time(2)},second)
    ]));
    const order=kind=>profileRows(kind,series).map(e=>e.key.directory);
    assert.deepEqual(order('directory'),['a','b','c']);
    assert.deepEqual(order('last'),['c','b','a']);
    assert.deepEqual(order('mean'),['a','c','b']);
    assert.deepEqual(order('min'),['c','b','a']);
    assert.deepEqual(order('max'),['a','c','b']);
    const {statuses,profiles}=profileFixture();
    const state=statusHistory(statuses.slice(0,3)),timings=profileHistory(profiles.slice(0,3));
    assert.deepEqual(sessions(lookup(recentHistory(1,successfulProfiles(state,timings)),compile)),[s1]);
    assert.deepEqual(successfulProfiles(state,recentHistory(1,timings)),[]);
});

test('failing module scripts: ownership, latest sessions, recovery across invocations, permutation and duplication laws',()=>{
    const record=(session,instance,project,module,script,at,level,dir='shared',invocation='check')=>
        status({...identity(session,instance,dir,script,1),invocation,attribution:{project,module,component:null}},at,level);
    const a=record(s1,'a','one','a','test',1,'failed');
    const recovered=record(s2,'a','one','a','test',2,'warned','different','test');
    const b=record(s2,'b','one','b','test',3,'failed');
    const bPass=record(s2,'b2','one','b','test',4,'passed'); // failure anywhere in newest session
    const otherProject=record(s2,'c','two','a','compile',5,'failed');
    const workspace=record(s2,'ws','one',null,'test',5,'failed');
    const legacy={...record(s2,'legacy','one','a','compile',2,'failed'),attribution:undefined};
    const records=[a,recovered,b,bPass,otherProject,workspace,legacy];
    const expected=[{project:'one',module:'b',script:'test'},{project:'two',module:'a',script:'compile'}];
    assert.deepEqual(failingModuleScripts([]),[]);
    assert.deepEqual(failingModuleScripts([a]),[{project:'one',module:'a',script:'test'}]);
    for(const order of permutations(records))assert.deepEqual(failingModuleScripts(order),expected);
    assert.deepEqual(failingModuleScripts([...records,...records]),expected);
    assert.deepEqual(failingModuleScripts(Object.freeze(records)),expected);
    assert.deepEqual(failingModuleScripts([...records,record(s3,'b','one','b','test',6,'passed')]),[expected[1]]);
    // Structural identity; a separator inside the project or module cannot collide.
    const left=record(s1,'x','a/b','c','test',1,'failed'),right=record(s2,'y','a','b/c','test',2,'passed');
    assert.deepEqual(failingModuleScripts([left,right]),[{project:'a/b',module:'c',script:'test'}]);
});

test('profile estimates use the median of five latest owned module attempts, independently per project/script/step',()=>{
    const {moduleProfileEstimates}=require('../src/index');
    const records=[999,900,10,20,30,40,50].map((ms,i)=>profile(status(identity(s1,'a'+i,'a','test',2),i,'passed'),ms*1e6));
    records.push({...records[0],attribution:{project:'other',module:'owner',component:null},durationNs:200e6},
        {...records[0],step:1,durationNs:100e6},{...records[0],script:'compile',durationNs:300e6},
        {...records[0],attribution:{project:'project',module:null,component:null},durationNs:1e12});
    const expected=moduleProfileEstimates(records);
    assert.equal(expected.length,4);
    assert.equal(expected.find(r=>r.project==='project'&&r.script==='test'&&r.step===2).durationMs,30);
    assert.equal(expected.find(r=>r.project==='other').durationMs,200);
    assert.deepEqual(moduleProfileEstimates([...records].reverse()),expected);
    assert.deepEqual(moduleProfileEstimates([]),[]);
    assert.equal(records[0].durationNs,999e6);
});

test('workspace step elapsed spans include overlap and gaps, not summed or longest producer duration',()=>{
    const {elapsedProfiles}=require('../src/index');
    const create=(instance,durationNs,seconds,change={})=>profile(status({
        ...identity(s1,instance,'.','test',2),attribution:{project:'project',module:null,component:null},
        workspaceStep:'check/test/2',...change
    },seconds,'passed'),durationNs);
    const a={...create('a',40,4),startedNs:10};
    const b={...create('b',50,5),startedNs:20};
    const c={...create('c',10,6),startedNs:80};
    // First dispatch at 10, last finishes at 90. Includes the gap before c.
    const records=[a,b,c];
    const timings=elapsedProfiles(records);
    assert.equal(timings.length,1);assert.equal(timings[0].durationNs,80n);
    assert.deepEqual(timings[0].records,records);
    assert.deepEqual(getSummary(profileHistory(records),{directory:'.',script:'test',step:2}),summary(80,80,1,80,80,1));
    assert.equal(sampleWorkDuration(profileHistory(records)[0].samples[0]),100n);
    const before=JSON.stringify(records);
    for(const order of permutations(records))assert.deepEqual(elapsedProfiles(order),timings);
    assert.equal(JSON.stringify(records),before);
    // Each independent call/step/invocation/project/session must have its own clock domain.
    for(const change of [{workspaceStep:'other'},{session:s2},{invocationId:'1-child'},{invocation:'test'},
        {step:3},{directory:'other'},{attribution:{project:'other',module:null,component:null}}]){
        assert.equal(elapsedProfiles([a,{...b,...change}]).length,2,JSON.stringify(change));
    }
    const {workspaceStep,startedNs,...legacy}=c;
    assert.deepEqual(elapsedProfiles([a,b,legacy]).map(t=>t.durationNs),[60n,10n]);
    const next={...a,session:s2,finishedAt:time(9),durationNs:100};
    assert.deepEqual(getSummary(profileHistory([...records,next]),{directory:'.',script:'test',step:2}),summary(100,90,1,80,100,2));
    const statusOf=r=>{const {durationNs,startedNs,...common}=r;return {...common,succeeded:true,exitCode:0,errors:[],warnings:[]};};
    const statuses=records.map(statusOf),series=profileHistory(records);
    assert.deepEqual(successfulProfiles(statusHistory(statuses),series),series);
    assert.deepEqual(successfulProfiles(statusHistory([{...statuses[0],succeeded:false},...statuses.slice(1)]),series),[]);
    assert.deepEqual(successfulProfiles(statusHistory(statuses),profileHistory(records.slice(1))),[]);
});
