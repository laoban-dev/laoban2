import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {workspaceExecutions,workspaceTimeline}=createRequire(import.meta.url)('../src');
const base={schemaVersion:1,session:'2026-12-25-001-test',invocation:'check',invocationId:'child',script:'test',step:2,
    workspaceStep:'step2',directory:'.',finishedAt:'2026-12-25T10:00:00Z',attribution:{project:'p',module:null,component:null}};
const producer=(instance,startedNs,durationNs,overrides={})=>({...base,instance,startedNs,durationNs,...overrides});
const status=(r,succeeded=true)=>{const {startedNs,durationNs,...id}=r;return {...id,succeeded,exitCode:succeeded?0:1,errors:[],warnings:[]};};
const report=(r,module,overrides={})=>{
    const {startedNs,workspaceStep,...id}=r;
    return {...id,instance:r.instance+':'+module,directory:'modules/'+module,attribution:{...r.attribution,module},
        reportSource:{instance:r.instance,project:r.attribution.project,module:null,file:'result.json'},...overrides};
};
const timeline=(p,s)=>workspaceTimeline(workspaceExecutions(p,s).at(-1),p,s);
function* permutations(xs){
    if(!xs.length){yield [];return;}
    for(let i=0;i<xs.length;i++)for(const rest of permutations(xs.filter((_,j)=>i!==j)))yield [xs[i],...rest];
}

test('exact intervals, actual observed membership and peak concurrency, invariant under every input ordering',()=>{
    const a=producer('a',100,20),b=producer('b',105,10),c=producer('c',120,7),d=producer('d',106,0);
    const p=[a,b,c,d],s=p.map(r=>status(r));
    const reports=[report(a,'fast'),report(a,'other'),report(b,'slow'),report(c,'last')];
    const statusReports=[status(report(a,'fast')),status(report(b,'status-only'))];
    const expected=timeline([...p,...reports],[...s,...statusReports]);
    assert.equal(expected.durationNs,27n);assert.equal(expected.peakConcurrency,2);
    assert.deepEqual(expected.groups.map(g=>[g.instance,g.startNs,g.finishNs,g.modules]),[
        ['a',0n,20n,['fast','other']],['b',5n,15n,['slow','status-only']],['d',6n,6n,[]],['c',20n,27n,['last']]]);
    for(const order of permutations(p))for(const statuses of permutations(s))
        assert.deepEqual(timeline([...order,...reports],[...statuses,...statusReports]),expected);
    // Translation of process clock does not affect offsets, duration or peak.
    const translated=p.map(r=>({...r,startedNs:r.startedNs+1234567}));
    assert.deepEqual(timeline([...translated,...reports],[...s,...statusReports]),expected);
});

test('separate occurrences, invocations and projects cannot share clocks or report owners; missing timing never looks successful',()=>{
    const a=producer('a',10,20),b=producer('b',15,5),missing=producer('missing',0,1);
    const later=producer('later',1,2,{invocationId:'child2',finishedAt:'2026-12-25T11:00:00Z'});
    const related=[status(a),status(b,false),status(missing),status(later)];
    const p=[a,b,later,report(a,'yes'),report(a,'wrong-project',{attribution:{project:'else',module:'wrong-project',component:null}}),
        report(a,'wrong-invocation',{invocationId:'child2'}),report(a,'wrong-step',{step:3})];
    const ex=workspaceExecutions(p,related);assert.equal(ex.length,2);
    assert.equal(ex[0].succeeded,false);assert.deepEqual(ex[0].missingTimingInstances,['missing']);
    const t=workspaceTimeline(ex[0],p,related);assert.deepEqual(t.groups[0].modules,['yes']);
    assert.equal(t.groups[1].succeeded,false);assert.equal(t.peakConcurrency,2);
    assert.equal(workspaceTimeline(ex[1],p,related).durationNs,2n);
    assert.equal(workspaceExecutions(p,[status(a),status(b),status(missing),status(later)])[0].succeeded,null);
    const {workspaceStep,startedNs,...legacy}=a;
    assert.equal(workspaceTimeline(workspaceExecutions([legacy],[status(legacy)])[0],[legacy],[status(legacy)]),undefined);
});

test('gaps and touching intervals are distinguished from cumulative work, including zero-width records',()=>{
    const p=[producer('a',1,2),producer('b',4,1),producer('c',5,1),producer('zero',6,0)];
    const t=timeline(p,p.map(r=>status(r)));
    assert.equal(t.durationNs,5n);assert.equal(t.peakConcurrency,1);assert.equal(t.groups.at(-1).durationNs,0n);
    const zero=producer('zero',0,0);
    assert.equal(timeline([zero],[status(zero)]).peakConcurrency,0);
});
