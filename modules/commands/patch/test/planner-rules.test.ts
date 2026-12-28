import {test} from 'node:test';
import assert from 'node:assert/strict';
import {attributionRules,verificationRules} from '../src/planner/rules';
import type {Impact,Occurrence,VerificationOps} from '../src/planner/rules';

// An integer revision and tuple report are deliberately unrelated to session
// documents, Git SHAs, module graphs or the native report format.
type Finding='A'|'B';
type Check=readonly [revision:number,finished:number,failures:readonly Finding[],absent:readonly Finding[]];
const tuples:VerificationOps<Check,Finding>={
    later:(a,b)=>b[0]>a[0]||b[0]===a[0]&&b[1]>a[1],
    failures:v=>v[2],
    provesAbsent:(v,f)=>v[3].includes(f)
};
const check=(r:number,t:number,failures:readonly Finding[]=[],absent:readonly Finding[]=[]):Check=>[r,t,failures,absent];
const rules=verificationRules(tuples);

test('recovery is symptom-scoped, revision-aware, and independent of arrival order',()=>{
    const old=check(1,1,['A','B']),sameTime=check(1,1,[],['A']),blocked=check(2,3),partial=check(3,4,[],['A']);
    const checks=[partial,old,blocked,sameTime];
    assert.deepEqual(rules.outstanding(checks),[{observation:old,failure:'B'}]);
    assert.deepEqual(rules.assess(checks),{outstanding:[{observation:old,failure:'B'}],
        recovered:[{occurrence:{observation:old,failure:'A'},proofs:[partial]}]});
    const another=check(4,5,[],['A']);
    assert.deepEqual(rules.assess([...checks,another]).recovered[0]?.proofs,[partial,another]);
    assert.deepEqual(rules.outstanding([...checks].reverse()),[{observation:old,failure:'B'}]);
    assert.deepEqual(rules.outstanding([sameTime,old]),[{observation:old,failure:'A'},{observation:old,failure:'B'}]);
    const recurrence=check(4,5,['A']);
    assert.deepEqual(rules.outstanding([...checks,recurrence]),[{observation:old,failure:'B'},{observation:recurrence,failure:'A'}]);
    assert.deepEqual(rules.outstanding([old,check(1,2,[],['A','B'])]),[]);
});

test('exactly the same rules work with a different representation and partial revision order',()=>{
    type Report={node:'root'|'left'|'right'|'merge';time:number;broken:Finding[];clear:Finding[]};
    const parents:Record<Report['node'],readonly Report['node'][]>={
        root:[],left:['root'],right:['root'],merge:['root','left','right']
    };
    const reports:VerificationOps<Report,Finding>={
        later:(a,b)=>a.node===b.node?a.time<b.time:parents[b.node].includes(a.node),
        failures:v=>v.broken,
        provesAbsent:(v,f)=>v.clear.includes(f)
    };
    const root:Report={node:'root',time:1,broken:['A'],clear:[]};
    const left:Report={node:'left',time:2,broken:[],clear:['A']};
    const right:Report={node:'right',time:3,broken:['A'],clear:[]};
    const merge:Report={node:'merge',time:4,broken:['A'],clear:[]};
    const alternative=verificationRules(reports);
    assert.deepEqual(alternative.outstanding([left,root,right,merge]),[{observation:right,failure:'A'},{observation:merge,failure:'A'}]);
    assert.deepEqual(alternative.first(alternative.outstanding([left,root,right,merge])),[{observation:right,failure:'A'}]);
    assert.deepEqual(alternative.latest([root,left,right]),[left,right]); // incomparable branches
    assert.deepEqual(alternative.latest([root,left,right,merge]),[merge]);
});

test('candidate interval excludes green ancestry and later deliveries and preserves uncertainty',()=>{
    type Delivery=readonly [revision:number,impact:Impact];
    const deliveries:Delivery[]=[[1,'affected'],[2,'affected'],[3,'missing-impact'],[4,'excluded'],[5,'project-wide-validation'],[6,'affected']];
    const attribute=attributionRules({contains:(a:number,b:number)=>a<=b},(v:Check)=>v[0],{
        revision:(d:Delivery)=>d[0],impact:(d:Delivery,_f:Finding)=>d[1]
    }).attribute;
    const failure:Occurrence<Check,Finding>={observation:check(5,2,['A']),failure:'A'};
    const result=attribute(failure,[check(1,1,[],['A'])])(deliveries);
    assert.deepEqual(result.interval,deliveries.slice(1,5));
    assert.deepEqual(result.candidates,[[2,'affected']]);
    assert.deepEqual(result.excludedCandidates,[[4,'excluded']]);
    assert.deepEqual(result.uncertainCandidates,[
        {delivery:[3,'missing-impact'],reason:'missing-impact'},
        {delivery:[5,'project-wide-validation'],reason:'project-wide-validation'}
    ]);
    assert.deepEqual(attribute(failure,[])(deliveries).interval,deliveries.slice(0,5));
    assert.equal(result.within(1),false);
    assert.equal(result.within(5),true);
});

test('attribution with a DAG retains changes not proven green on every branch',()=>{
    type Revision={readonly id:number;readonly parents:readonly number[]};
    const root:Revision={id:0,parents:[]};
    const left:Revision={id:1,parents:[0]};
    const right:Revision={id:2,parents:[0]};
    const merged:Revision={id:3,parents:[0,1,2]};
    const unrelated:Revision={id:4,parents:[0]};
    const after:Revision={id:5,parents:[0,1,2,3]};
    const attribute=attributionRules(
        {contains:(a:Revision,b:Revision)=>a.id===b.id||b.parents.includes(a.id)},
        (v:{at:Revision})=>v.at,
        {revision:(d:Revision)=>d,impact:(_d:Revision,_f:Finding)=>'affected'}
    ).attribute;
    const failure={observation:{at:merged},failure:'A' as const};
    const revisions=[root,left,right,merged,unrelated,after];
    assert.deepEqual(attribute(failure,[{at:left},{at:right}])(revisions).candidates,[left,right,merged]);
    assert.deepEqual(attribute(failure,[{at:left}])(revisions).candidates,[right,merged]);
});
