import {test} from 'node:test';
import assert from 'node:assert/strict';
import {correctionRules} from '../src/planner/correction-rules';
import {activityReceipts,factReceipts} from '../src/planner/investigation-evidence';
import type {InvestigationScope} from '../src/planner/investigation-evidence';
import type {InvestigationFact} from '../src/evidence/contract';
import type {ResolutionActivity} from '../src/task-activity';
import {commissionQueue} from '../src/planner/investigation-order';

test('correction proof is independent of the representation, completion and unrelated failures',()=>{
    type Correction={at:number;target:number;scope:readonly string[]};
    type Check={at:number;finished:boolean;green:boolean;passed:readonly string[];time:number};
    const rules=correctionRules<Correction,number,string,Check>({contains:(a,b)=>a<=b},
        {revision:c=>c.at,sameTarget:(a,b)=>a.target===b.target,failures:c=>c.scope},
        {revision:v=>v.at,completed:v=>v.finished,wholeProjectPass:v=>v.green,
            provesAbsent:(v,f)=>v.passed.includes(f),compareCompletion:(a,b)=>a.time-b.time});
    const c:Correction={at:3,target:1,scope:['A','B']},other:Correction={at:4,target:2,scope:['B']};
    const checked:Check={at:4,finished:true,green:false,passed:['A','B'],time:5};
    const invalid=[{...checked,at:2},{...checked,finished:false},{...checked,passed:['A']}];
    assert.equal(rules.proof([c,other],invalid)(c),undefined);
    assert.equal(rules.proof([c,other],[{...checked,time:10},checked,...invalid])(c),checked);
    // A later declaration for the same target bounds the earlier proof even
    // if its own scope cannot be identified.
    assert.equal(rules.proof([c,{at:4,target:1,scope:[]}],[checked])(c),undefined);
    assert.equal(rules.proof([c,{at:5,target:1,scope:[]}],[checked])(c),checked);
    assert.equal(rules.proof([c],[checked])({...c,scope:[]}),undefined);
    const green={...checked,green:true};
    assert.equal(rules.proof([c],[green])({...c,scope:[]}),green);
});

const scope:InvestigationScope={targetSession:'failed',key:'task/change',number:99,checkedRevision:'checked',failureIds:['A']};
const request:ResolutionActivity={session:'req',targetSession:'failed',key:'task/change',number:99,checkedRevision:'checked',failureIds:['A'],
    sourceRevision:'source',filename:'patch.zip',copied:true,started:null,completed:null};
const receipt:ResolutionActivity={...request,session:'answer',copied:false,noChange:{requestSession:'req',reason:'reviewed'}};
const fact=(r:ResolutionActivity):InvestigationFact=>({session:r.session,targetSession:r.targetSession,key:r.key,number:r.number,
    kind:r.ignored?'ignored':r.noChange?'no-change':'requested',
    ...(r.checkedRevision?{checkedRevision:r.checkedRevision}:{}),...(r.failureIds?{failureIds:r.failureIds}:{}),
    ...(r.sourceRevision?{sourceRevision:r.sourceRevision}:{}),...(r.noChange?{requestSession:r.noChange.requestSession}:{})});

test('receipt state uses the same rules for recorded activities and planner facts',()=>{
    const replay={...request,session:'replay'};
    const cases:[ResolutionActivity[],InvestigationScope,string][]=[
        [[],scope,'unrequested'],
        [[request],scope,'requested'],
        [[receipt],scope,'unrequested'], // no request, no proof of investigation
        [[receipt,request],scope,'no-change'],
        [[replay,receipt,request],scope,'no-change'],
        [[{...replay,sourceRevision:'new'},receipt,request],scope,'requested'],
        [[receipt,request],{...scope,failureIds:['A','B']},'unrequested'],
        [[receipt,request],{...scope,checkedRevision:'new'},'unrequested'],
        [[receipt,request],{...scope,targetSession:'new'},'unrequested'],
        [[receipt,request],{...scope,key:'other/change'},'unrequested'],
        [[receipt,request],{...scope,number:100},'unrequested'],
        [[{...receipt,sourceRevision:'different'},request],scope,'requested'],
        [[{...receipt,noChange:{requestSession:'missing',reason:'wrong'}},request],scope,'requested'],
        [[{...request,ignored:true,copied:false},receipt,request],scope,'ignored'],
        [[{...request,failureIds:undefined,checkedRevision:undefined}],scope,'requested']
    ];
    for(const [rows,target,expected] of cases){
        assert.equal(activityReceipts.identify(rows)(target).state,expected);
        assert.equal(factReceipts.identify(rows.map(fact))(target).state,expected);
    }
    assert.equal(activityReceipts.identify([{...request,copied:false}])(scope).state,'unrequested');
});

test('queue groups only new work by conversation and observation, in arrival order',()=>{
    type Row={id:number;arrival:number;group?:string;requested?:boolean};
    const queue=commissionQueue<Row>({unrequested:r=>!r.requested,conversation:r=>r.group,compare:(a,b)=>a.arrival-b.arrival});
    const rows:Row[]=[{id:1,arrival:4,group:'task/A'},{id:99,arrival:1,group:'task/A'},
        {id:2,arrival:2,group:'task/B'},{id:3,arrival:0,group:'task/A',requested:true},
        {id:4,arrival:3},{id:5,arrival:5}];
    assert.deepEqual(queue(rows).map(g=>g.map(r=>r.id)),[[99,1],[2],[4],[5]]);
    assert.deepEqual(queue([...rows].reverse()),queue(rows));
});
