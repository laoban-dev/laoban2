import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalisePlannerEvidence,wholeProjectRevision} from '../src/evidence/adapter';
import {assessDeliveryRecords} from '../src/delivery/assessment';
import {verificationOutcome} from '../src/evidence/verification-facts';
import type {DeliveryHistoryRecord} from '../src';
import type {CheckFact} from '../src/evidence/contract';
import type {StatusRecord} from '@laoban/session';
import type {VerificationState} from '../src/attention';

const project='@test/project',a='a'.repeat(40),b='b'.repeat(40);
const manifest={version:1,project,baseRevision:a,thread:{id:'quality',title:'Quality'},change:{id:'change',attempt:1}};
const session=(n:number)=>'2026-12-29-'+String(n).padStart(3,'0')+'-patch-receive';
const started='2026-12-29T00:00:00Z',completed='2026-12-29T00:01:00Z';
const git=(commitSha:string,dirty=false)=>({kind:'repository',commitSha,commitMessage:'test',dirty,changedFiles:[]});
const receipt=(n:number,delivery:Record<string,unknown>,end:unknown=git(b)):DeliveryHistoryRecord=>({
    session:session(n),started,completed,succeeded:true,commandsSucceeded:true,evidenceSucceeded:true,invocation:null,
    completionMetadata:{delivery:{filename:'change.zip',manifest,revision:b,patchCheck:true,headMoved:false,...delivery},git:end}
});
const blocked:CheckFact={check:'test:2',module:'b',outcome:'blocked',failures:{kind:'missing',reasons:['Failed prerequisite']}};
const status=(n:number):StatusRecord=>({schemaVersion:1,session:session(n),instance:'report',invocation:'check',script:'test',step:1,
    directory:'a',finishedAt:completed,succeeded:true,exitCode:null,errors:[],warnings:[],attribution:{project,module:'a',component:null}});
const missing={kind:'missing',reasons:['No definitive revision observation']};

test('verification outcome rules preserve pinning and completion precedence for every state',()=>{
    const states:readonly VerificationState[]=['passed','failed','inconclusive','pending','unverified'];
    const expected:Record<VerificationState,readonly VerificationState[]>={
        passed:['inconclusive','inconclusive','passed','passed'],
        failed:['inconclusive','inconclusive','failed','failed'],
        inconclusive:['inconclusive','inconclusive','inconclusive','inconclusive'],
        pending:['pending','unverified','pending','unverified'],
        unverified:['pending','unverified','pending','unverified']
    };
    for(const state of states){
        const actual=[false,true].flatMap(pinned=>[false,true].map(finalised=>verificationOutcome({state,pinned,finalised})));
        assert.deepEqual(actual,expected[state],state);
    }
});

test('only pinned local or worker results retain definitive checks; acquired coverage overrides receipt scope',()=>{
    const scopes:readonly [Record<string,unknown>,unknown,VerificationState][]=[
        [{check:true},git(b),'passed'],
        [{check:false},git(b),'failed'],
        [{check:true,headMoved:true},git(b),'inconclusive'],
        [{check:true,headMoved:undefined},git(b),'inconclusive'],
        [{check:true},git(a),'inconclusive'],
        [{check:true},git(b,true),'inconclusive'],
        [{check:true},null,'inconclusive'],
        [{check:false,workerDispatch:true,workerRevision:b},git(a),'failed'],
        [{check:true,workerDispatch:true,workerRevision:a},git(b),'inconclusive'],
        [{check:undefined},git(b),'unverified']
    ];
    for(const [delivery,end,outcome] of scopes){
        const r=receipt(1,{verificationScope:'whole-project',...delivery},end);
        const result=normalisePlannerEvidence([r],[status(1)],project,new Map(),new Map([[r.session,[blocked]]])).verification[0];
        assert.equal(result?.outcome,outcome);
        if(outcome==='passed'||outcome==='failed')assert.deepEqual(result?.checks,{kind:'known',value:[
            {check:'test:1',module:'a',outcome:'passed',failures:{kind:'known',value:[]}},blocked
        ]});
        else assert.deepEqual(result?.checks,missing);
    }
    const r=receipt(1,{check:true,verificationScope:'whole-project'});
    const verify=(whole:ReadonlyMap<string,string>)=>normalisePlannerEvidence([r],[],project,whole).verification[0];
    assert.equal(verify(new Map())?.wholeProject,true);
    assert.equal(verify(new Map([[r.session,a]]))?.wholeProject,false);
    assert.equal(verify(new Map([[r.session,b]]))?.wholeProject,true);
    const unpinned=receipt(1,{check:true,headMoved:true,verificationScope:'whole-project'});
    assert.equal(normalisePlannerEvidence([unpinned],[],project,new Map([[r.session,b]])).verification[0]?.wholeProject,true);
    assert.deepEqual(normalisePlannerEvidence([r],[],project,new Map(),new Map([[r.session,[blocked]]])).verification[0]?.checks,{kind:'known',value:[blocked]});
});

test('batch membership cannot substitute for owner evidence and preserves the owner revision and identity',()=>{
    const batch={revision:b,session:session(2),members:[
        {session:session(1),revision:a,filename:'change.zip'},{session:session(2),revision:b,filename:'change.zip'}
    ]};
    const first=receipt(1,{revision:a,check:false,batch});
    const last=receipt(2,{check:false,batch,manifest:{...manifest,change:{id:'next',attempt:1}}});
    assert.deepEqual(normalisePlannerEvidence([first],[status(1)],project).verification,[]);
    const result=normalisePlannerEvidence([first,last],[status(1),status(2)],project).verification;
    assert.equal(result.length,1);
    assert.equal(result[0]?.session,last.session);
    assert.equal(result[0]?.revision,b);
    assert.equal(result[0]?.delivery?.key,'quality/next');
    assert.deepEqual(result[0]?.checks,{kind:'known',value:[{check:'test:1',module:'a',outcome:'passed',failures:{kind:'known',value:[]}}]});
});

test('active checks replace same-session observations and only unfinished integrations supply fallback evidence',()=>{
    const active:DeliveryHistoryRecord={...receipt(1,{check:true}),completed:null,active:true,
        invocation:{metadata:{command:'check',git:git(b),wholeProject:true}}};
    const live:DeliveryHistoryRecord={session:session(2),started,completed:null,succeeded:null,commandsSucceeded:null,evidenceSucceeded:null,
        invocation:null,active:true,liveDelivery:{filename:'change.zip',manifest,revision:b,patchCheck:true}};
    const inactive:DeliveryHistoryRecord={...live,session:session(3),timedOut:true};
    const records=[live,active,inactive],assessments=assessDeliveryRecords(records);
    const result=normalisePlannerEvidence(records,[status(1)],project,new Map(),new Map(),assessments).verification;
    assert.deepEqual(result,[
        {session:active.session,revision:b,completed:null,outcome:'pending',wholeProject:false,checks:{kind:'missing',reasons:['Check has no completed result']}},
        {session:inactive.session,revision:b,completed:null,outcome:'unverified',assessment:assessments.get(inactive.session),wholeProject:false,checks:{kind:'missing',reasons:['Session timed out without completion evidence']}},
        {session:live.session,revision:b,completed:null,outcome:'pending',assessment:assessments.get(live.session),wholeProject:false,checks:{kind:'missing',reasons:['Integration not finalised']}}
    ]);
    const {liveDelivery:_,...withoutDelivery}=live;
    assert.deepEqual(normalisePlannerEvidence([withoutDelivery],[],project).verification,[]);
    assert.equal(wholeProjectRevision(active.invocation),b);
    assert.equal(wholeProjectRevision({metadata:{command:'check',git:git(b,true),wholeProject:true}}),undefined);
    assert.equal(wholeProjectRevision({metadata:{command:'test',git:git(b),wholeProject:true}}),undefined);
    assert.equal(wholeProjectRevision({metadata:{command:'check',git:git(b)}}),undefined);
});

test('investigations preserve receipt order, precedence, references and even ignored no-change evidence',()=>{
    const target={number:7,key:'quality/change',filename:'change.zip',targetSession:session(1),checkedRevision:b,failureIds:['failure']};
    const make=(n:number,resolution:Record<string,unknown>,succeeded=true):DeliveryHistoryRecord=>({
        session:session(n),started,completed,succeeded,commandsSucceeded:succeeded,evidenceSucceeded:true,invocation:null,
        completionMetadata:{resolution:{...target,...resolution}}
    });
    const noChange={reason:'not attributable',requestSession:session(2)};
    const input=[make(2,{copied:true,sourceRevision:a}),make(4,{copied:true,noChange,ignored:true}),make(3,{copied:true,noChange}),make(5,{copied:true,ignored:true},false)];
    const common={number:7,key:target.key,targetSession:target.targetSession,started,completed,checkedRevision:b,failureIds:['failure']};
    assert.deepEqual(normalisePlannerEvidence(input,[],project).investigations,[
        {...common,session:session(5),kind:'unconfirmed'},
        {...common,session:session(4),kind:'ignored',evidence:noChange.reason,requestSession:noChange.requestSession},
        {...common,session:session(3),kind:'no-change',evidence:noChange.reason,requestSession:noChange.requestSession},
        {...common,session:session(2),kind:'requested',sourceRevision:a}
    ]);
});

test('a terminal non-owner progress receipt alone does not prove its intermediate revision',()=>{
    const batch={revision:b,session:session(2),members:[
        {session:session(1),revision:a,filename:'change.zip'},{session:session(2),revision:b,filename:'change.zip'}
    ]};
    const r=receipt(1,{revision:a,check:true,batch,checkCompletedAt:completed});
    const live:DeliveryHistoryRecord={...r,completed:null,completionMetadata:undefined,active:true,
        liveDelivery:(r.completionMetadata as {delivery:Record<string,unknown>}).delivery};
    const assessment=assessDeliveryRecords([live]);
    const result=normalisePlannerEvidence([live],[],project,new Map(),new Map(),assessment).verification[0];
    assert.equal(result?.outcome,'pending');
    assert.strictEqual(result?.assessment,assessment.get(live.session));
});
