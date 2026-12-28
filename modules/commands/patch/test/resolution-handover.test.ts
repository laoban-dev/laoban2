import {assessVerification} from '../src/planner/failures';
import {revisionAncestry} from '../src/planner/history';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolutionContext,noChangeResult} from '../src/planner/resolution-handover';
import {resolutionActivities} from '../src/task-activity';
import {normalisePlannerEvidence} from '../src/evidence/adapter';
import type {FailureAttention,ResolutionPlan} from '../src/planner/resolution-planner';
import type {ResolutionActivity} from '../src/task-activity';
import type {DeliveryHistoryRecord} from '../src';

const request:ResolutionActivity={session:'request',targetSession:'check',key:'task/change',number:12,filename:'a.zip',copied:true,
    sourceRevision:'a'.repeat(40),checkedRevision:'b'.repeat(40),failureIds:['A'],started:null,completed:null};
test('no-change uses the exact copied, scoped request and remains an investigation fact',()=>{
    const result=noChangeResult([request],'request','Reviewed changed files and traced error to another component');
    assert.equal(result.copied,false);assert.equal(result.sourceRevision,request.sourceRevision);assert.deepEqual(result.failureIds,['A']);
    assert.equal(result.noChange?.requestSession,'request');
    const receipt:DeliveryHistoryRecord={session:'receipt',started:null,completed:'2026-12-27T12:00:00Z',succeeded:true,commandsSucceeded:true,evidenceSucceeded:true,
        invocation:{},completionMetadata:{resolution:result}};
    const activities=resolutionActivities([receipt]);
    assert.equal(activities[0]?.noChange?.reason,result.noChange?.reason);
    const evidence=normalisePlannerEvidence([receipt],[],'@test/project');
    assert.deepEqual(evidence.investigations,[{session:'receipt',targetSession:'check',key:'task/change',number:12,kind:'no-change',
        failureIds:['A'],sourceRevision:request.sourceRevision,checkedRevision:request.checkedRevision,requestSession:'request',completed:receipt.completed,evidence:result.noChange?.reason}]);
    assert.throws(()=>noChangeResult([request,...activities],'request','again'),/already recorded/);
    assert.throws(()=>noChangeResult([{...request,copied:false}],'request','reason'),/No scoped/);
    assert.throws(()=>noChangeResult([request],'wrong','reason'),/No scoped/);
    assert.throws(()=>noChangeResult([request],'request',' '),/--reason/);
});

test('handover distinguishes commissioned scope, separate outstanding failure and authored commit bodies',()=>{
    const a:FailureAttention={failure:{id:'A',check:'test:2',module:'m',stable:true,label:'a.test.ts'},firstObserved:['checked'],observedAt:['checked'],
        observedSessions:['check'],lastKnownGood:['good'],candidates:[{number:12,session:'r12',key:'task/change',revision:'a'}],
        otherRevisions:['b'],uncertainCandidates:[],excludedCandidates:[],attributionGaps:[],actionability:'investigate',confidence:'strong-lead',investigations:[]};
    const b:FailureAttention={...a,failure:{...a.failure,id:'B',label:'b.test.ts'},candidates:[{number:13,session:'r13',key:'other/change',revision:'b'}]};
    const plan:ResolutionPlan={verificationAssessment:assessVerification([],revisionAncestry({head:'checked',complete:true,revisions:[]})),investigationAssessments:[],head:'checked',headVerification:'failed',outstandingChecks:[],verified:[],failures:[a,b],corrections:[],pendingCorrections:[],investigationQueue:[],rebases:[],ignoredRebases:[],unverified:[],historicalSessions:[],recommended:[]};
    const text=resolutionContext({filename:'a.zip',state:'check failed',session:'check',failureIds:['A']},plan,new Map([
        ['a','feat: A\n\nReason for A\n\nDevelopment-Thread: task\nChange-Id: change\nChange-Attempt: 1\n'],
        ['b','feat: B\n\nReason for B']]));
    assert.match(text,/a\.test\.ts \[A\]/);assert.match(text,/last green or compatible scope pass: good/);
    assert.match(text,/Other outstanding failures[^\n]*\n- test:2 m b\.test\.ts/);
    assert.match(text,/Reason for A/);assert.match(text,/Reason for B/);assert.doesNotMatch(text,/Development-Thread:/);
});
