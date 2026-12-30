import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {StatusRecord} from '@laoban/session';
import type {DeliveryHistoryRecord} from '../src';
import {assessDeliveryRecords} from '../src/delivery/assessment';
import {deliveryObservationState,rebaseEvidence,verificationEvidence} from '../src/attention';
import {parseManifest} from '../src/delivery/manifest';
import {taskPatches} from '../src/task-activity';
import {liveDeliveryRows} from '../src/attention-rows';
import {normalisePlannerEvidence} from '../src/evidence/adapter';
import {planResolution} from '../src/planner/resolution-planner';
import {checkAttention} from '../src/planner/check-attention';
import {decideResolution} from '../src/attention-selection';
import {attentionOutcomes,resolutionAction} from '../src/attention-outcomes';
import {projectTaskOverview} from '../src/task-overview-model';
import type {CheckFact,IntegrationFact,VerificationFact,PlannerEvidence} from '../src/evidence/contract';

const project='@laoban/laoban2',base='a'.repeat(40),revision='b'.repeat(40),next='c'.repeat(40);
const task={id:'polish',title:'polish'};
const manifest={version:1,project,baseRevision:base,thread:task,change:{id:'publish-git-first',attempt:1}};
const session='2026-12-30-009-patch-receive',finished='2026-12-30T10:30:00Z';
const known=<T>(value:T)=>({kind:'known' as const,value});
const missing={kind:'missing' as const,reasons:['No report']};
const live=(data:object):DeliveryHistoryRecord=>({session,started:'2026-12-30T10:00:00Z',completed:null,succeeded:null,
    commandsSucceeded:null,evidenceSucceeded:null,invocation:null,active:true,
    liveDelivery:{filename:'patch.zip',manifest,patchNumber:290,...data}});
const pinned={check:false,headMoved:false,checkCompletedAt:finished};
const receipt=(data:object)=>live({patchCheck:true,revision,parentRevision:base,...data});
const patch=(data:object)=>taskPatches([live(data)],parseManifest,project)[0]!;
const head={head:revision,complete:true,revisions:[{revision:base,parents:[]},{revision,parents:[base]}]};
const descendant={...head,head:next,revisions:[...head.revisions,{revision:next,parents:[revision]}]};
const owner:IntegrationFact={session,key:'polish/publish-git-first',number:290,task,attempt:1,revision,parent:base,paths:known(['config.yaml']),affected:known(['workflows']),fullValidation:true,changed:[]};
const symptom={id:'publication',check:'test:2',module:'workflows',stable:true};
const failed:CheckFact={check:symptom.check,module:symptom.module,outcome:'failed',failures:known([symptom])};
const verification:VerificationFact={session,revision,completed:finished,outcome:'failed',wholeProject:true,delivery:owner,checks:known([failed])};
const facts=(integrations:IntegrationFact[]=[owner],checks:VerificationFact[]=[verification]):PlannerEvidence=>({integrations,verification:checks,admissions:[],investigations:[]});
const plan=(integrations:IntegrationFact[]=[owner],checks:VerificationFact[]=[verification])=>planResolution(facts(integrations,checks),head);
const row=()=>patch({revision,patchCheck:true,...pinned});
const action=(p=plan())=>{
    const history=[row()];
    const items=checkAttention({session,revision,state:'failed'},p,history);
    const view={items,history,plan:p,check:'failed',session};
    return resolutionAction(view,decideResolution(view));
};

// Admission and progress are independent. No filesystem, clocks or subprocesses.
for(const phase of ['rebase handover','integrating','check running'])test('rejected admission beats '+phase,()=>{
    const record=live({patchCheck:false,phase});
    const assessed=taskPatches([record],parseManifest,project)[0];
    assert.equal(assessed?.state,'rebase required');
    assert.equal(assessed?.assessment?.rule,'rebase-required');
    assert.equal(rebaseEvidence([record],parseManifest)[0]?.session,session);
    assert.equal(normalisePlannerEvidence([record],[],project).admissions[0]?.outcome,'rebase');
});
test('interrupted rebase remains actionable after expiry',()=>{
    const record={...live({patchCheck:false,phase:'rebase handover'}),timedOut:true as const};
    const evidence=normalisePlannerEvidence([record],[],project);
    assert.equal(planResolution(evidence,head).rebases[0]?.number,290);
    assert.equal(rebaseEvidence([record],parseManifest).length,1);
});
for(const phase of ['check running','check queued','check offered','check deferred'])test('unfinished '+phase+' is not liveness proof',()=>{
    const record=receipt({phase});
    const assessed=taskPatches([record],parseManifest,project)[0];
    assert.equal(assessed?.state,'check pending');
    assert.equal(assessed?.assessment?.rule,'integrated-without-result');
    assert.equal(normalisePlannerEvidence([record],[],project).verification[0]?.outcome,'pending');
});
test('expired integrated session stays integrated but unverified',()=>{
    const record={...receipt({phase:'check running'}),timedOut:true as const};
    const evidence=normalisePlannerEvidence([record],[],project);
    assert.equal(evidence.integrations.length,1);
    assert.equal(evidence.verification[0]?.outcome,'unverified');
});
test('pinned failed result beats stale phase',()=>{
    const record=receipt({...pinned,phase:'check running'});
    const assessed=taskPatches([record],parseManifest,project)[0];
    assert.equal(assessed?.state,'check failed');
    assert.equal(assessed?.assessment?.rule,'check-failed');
    assert.equal(verificationEvidence([record])[0]?.state,'failed');
});
test('pinned pass beats stale phase',()=>assert.equal(deliveryObservationState({patchCheck:true,revision,...pinned,check:true,phase:'check running'},true),'verified'));
test('head movement is inconclusive even after pinned completion',()=>assert.equal(deliveryObservationState({patchCheck:true,revision,...pinned,headMoved:true},true),'check inconclusive'));
test('290: broad impact direct owner is a route, not strong causal attribution',()=>{
    const p=plan();
    assert.deepEqual(p.failures[0]?.candidates.map(c=>c.number),[290]);
    assert.equal(p.failures[0]?.confidence,'ambiguous');
    assert.ok(p.failures[0]?.attributionGaps.includes('direct-verification-owner'));
    const a=action(p);assert.equal(a.kind,'handover');if(a.kind==='handover')assert.equal(a.item.number,290);
});
test('known module impact is preferred over check ownership',()=>{
    const earlier={...owner,session:'earlier',key:'polish/earlier',number:289,revision:base,parent:null,fullValidation:false};
    assert.deepEqual(plan([earlier,owner]).failures[0]?.candidates.map(c=>c.number),[289]);
});
test('recorded exclusion cannot become an owner-based candidate',()=>{
    const p=plan([{...owner,fullValidation:false,affected:known(['other'])}]);
    assert.equal(p.failures[0]?.actionability,'insufficient-evidence');
    assert.equal(action(p).kind,'guide');
});
test('a standalone failed check has no invented owner',()=>{
    const {delivery:_,...standalone}=verification;
    const p=plan([owner],[standalone]);
    assert.equal(p.failures[0]?.actionability,'insufficient-evidence');
    assert.equal(action(p).kind,'guide');
});
test('a shared failure cannot be assigned to the final member on ownership alone',()=>{
    const batch={session,revision,members:[{session,revision,filename:'patch.zip'}]};
    const p=plan([owner],[{...verification,batch}]);
    assert.deepEqual(p.failures[0]?.candidates,[]);
});
test('verification without module report still retains a precise direct owner',()=>{
    const p=plan([owner],[{...verification,checks:missing}]);
    assert.equal(p.headVerification,'failed');assert.equal(action(p).kind,'handover');
});
test('cobol-ts: quality configuration failure before reports blocks check, not evidence',()=>{
    const cobol='cobol-ts';
    const record=receipt({...pinned,manifest:{...manifest,project:cobol,thread:{id:'quality',title:'Quality'},change:{id:'declare-architectural-membership',attempt:1}}});
    const observation:StatusRecord={schemaVersion:1,session,instance:'quality',invocation:'check',script:'qualityCheck',step:1,directory:'.',
        finishedAt:finished,succeeded:false,exitCode:1,errors:['Error: architecture: unknown field roles','Error: architecture: unknown field requireRole','Error: architecture: unknown field requireComponent'],warnings:[],
        attribution:{module:null,project:cobol,component:null}};
    const blocked:CheckFact[]=['compile:1','testTypecheck:1','test:1','testSummary:1'].map(check=>({check,module:null,outcome:'blocked',failures:missing}));
    const evidence=normalisePlannerEvidence([record],[observation],cobol,new Map(),new Map([[session,blocked]]));
    const p=planResolution(evidence,head);
    assert.equal(p.headVerification,'failed');assert.equal(p.failures.length,3);assert.ok(p.failures.every(f=>f.failure.check==='qualityCheck:1'&&f.failure.module===null&&f.candidates[0]?.number===290));
    const history=taskPatches([record],parseManifest,cobol);
    const items=checkAttention({session,revision,state:'failed'},p,history);const view={items,history,plan:p,session,check:'failed'};
    assert.equal(resolutionAction(view,decideResolution(view)).kind,'handover');
});
test('current unresolved failure without attribution is not historical',()=>{
    const p=plan([{...owner,affected:known(['other']),fullValidation:false}]);
    const history=[row()],items=checkAttention({session,revision,state:'failed'},p,history);
    const overview=projectTaskOverview([{...task,history}],attentionOutcomes(items,[],history),p,[]);
    assert.deepEqual(overview.rows[0]?.result,{kind:'state',state:'check failed — see project actions'});
    assert.equal(overview.otherActions.length,1);
});
test('a compatible descendant pass clears earlier failure',()=>{
    const p=planResolution(facts([owner],[verification,{...verification,session:'next',revision:next,outcome:'passed',checks:known([{...failed,outcome:'passed',failures:known([])}])}]),descendant);
    assert.equal(p.headVerification,'passed');assert.equal(p.failures.length,0);
});

test('289/288: status consumes terminal rebase and pending check rather than progress labels',()=>{
    const rejected=live({patchCheck:false,phase:'rebase handover'});
    const waiting={...receipt({phase:'check running',patchNumber:288,manifest:{...manifest,change:{id:'earlier',attempt:1}}}),session:'2026-12-30-008-patch-receive'};
    const records=[rejected,waiting],p=planResolution(normalisePlannerEvidence(records,[],project),head);
    const liveRows=liveDeliveryRows(records,project,p,m=>({thread:m.thread.id,title:m.thread.title,change:m.change.id,attempt:m.change.attempt}));
    assert.equal(p.rebases.length,1);
    assert.deepEqual(liveRows.items.map(i=>[i.session,i.state]),[[waiting.session,'check pending']]);
    assert.equal(attentionOutcomes(liveRows.items,[]).inProgress.length,0);
});

test('known rebase remains actionable before unattributed project inspection',()=>{
    const p=plan([{...owner,affected:known(['other']),fullValidation:false}]);
    const history=[row()];
    const items=[...checkAttention({session,revision,state:'failed'},p,history),
        {filename:'workers.zip',state:'rebase required',session:'rejected',thread:'workers',number:289,key:'workers/smb'}];
    const view={items,history,plan:p,check:'failed',session};
    const result=resolutionAction(view,decideResolution(view));
    assert.equal(result.kind,'handover');
    if(result.kind==='handover')assert.equal(result.item.number,289);
});

test('worker offer is a recorded event, not a verified or running check',()=>{
    const record=receipt({workerDispatch:true,phase:'check offered'});
    assert.equal(taskPatches([record],parseManifest,project)[0]?.state,'check offered');
    assert.equal(normalisePlannerEvidence([record],[],project).verification[0]?.outcome,'pending');
});

test('wrong worker revision: all consumers retain one named inconclusive assessment',()=>{
    const record=receipt({...pinned,check:true,workerDispatch:true,workerRevision:next});
    const records=[record],assessments=assessDeliveryRecords(records),assessment=assessments.get(session);
    assert.equal(assessment?.rule,'revision-mismatch');
    assert.deepEqual(assessment?.result,{state:'check inconclusive',verification:'inconclusive'});
    const history=taskPatches(records,parseManifest,project,{},assessments);
    const observations=verificationEvidence(records,false,assessments);
    const evidence=normalisePlannerEvidence(records,[],project,new Map(),new Map(),assessments);
    assert.strictEqual(history[0]?.assessment,assessment);
    assert.strictEqual(observations[0]?.assessment,assessment);
    assert.strictEqual(evidence.verification[0]?.assessment,assessment);
    assert.equal(history[0]?.state,'check inconclusive');
    assert.equal(observations[0]?.state,'inconclusive');
    assert.equal(evidence.verification[0]?.outcome,'inconclusive');
    assert.equal(planResolution(evidence,head).headVerification,'inconclusive');
});
