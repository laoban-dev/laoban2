import {assessVerification} from '../../src/planner/failures';
import {revisionAncestry} from '../../src/planner/history';
import type {ResolutionPlan} from '../../src/planner/resolution-planner';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {attentionActions,identifyAttention,resolveAttention,selectFailure,nextUnrequestedFailure} from '../../src/attention-actions';
import {resolutionLinks} from '../../src/task-activity';
import type {ResolutionActivity,TaskPatch} from '../../src/task-activity';
import type {AttentionItem,ChangeManifest} from '../../src';
import type {Verification} from '../../src/attention';

const manifest=(change:string,attempt=1):ChangeManifest=>({version:1,project:'@test/project',baseRevision:null,baseSnapshot:'base.zip',thread:{id:'review',title:'Review'},change:{id:change,attempt}});
const patch=(number:number,change:string,state:string,revision?:string):TaskPatch=>({key:'review/'+change,number,session:'receipt-'+number,filename:change+'.zip',manifest:manifest(change),state,revision,started:null,completed:null});
const red=patch(17,'red','check failed','a'.repeat(40));
const repair=patch(42,'repair','check failed','b'.repeat(40));
const ref=(p:TaskPatch)=>({number:p.number,session:p.session,key:p.key});
const request:ResolutionActivity={targetSession:red.session,key:red.key,number:red.number,filename:red.filename,copied:true,session:'request',started:null,completed:null};
const correction={...repair,manifest:{...repair.manifest!,resolves:[ref(red)]}};
const fixed={...patch(43,'fixed','verified','c'.repeat(40)),manifest:{...manifest('fixed'),resolves:[ref(red),ref(repair)]}};
const item=(p:TaskPatch):AttentionItem=>({filename:p.filename,thread:'review',change:p.manifest!.change.id,attempt:p.manifest!.change.attempt,session:p.session,revision:p.revision,state:p.state});
const incoming=(p:TaskPatch)=>({filename:p.filename,manifest:p.manifest!,state:'new'});
const ready=(p:TaskPatch):AttentionItem=>({...item(p),session:undefined,revision:undefined,state:'ready'});
const failureEvidence:Verification[]=[{revision:repair.revision!,session:repair.session,state:'failed'},{revision:red.revision!,session:red.session,state:'failed'}];
async function project(items:AttentionItem[],history:TaskPatch[],responses:Parameters<typeof resolutionLinks>[2],evidence:Verification[]){
    identifyAttention(items,history,[request]);
    const raw=await resolutionLinks(history,[request],responses,evidence,async()=>true);
    const {links,outstanding}=resolveAttention(items,history,raw,undefined);
    return {links,outstanding,actions:attentionActions(outstanding,links,history)};
}

test('requested, incoming, failed and verified corrective deliveries retain exact links and one actionable response',async()=>{
    const before=await project([item(red)],[red],[],failureEvidence);
    assert.deepEqual(before.links,[]);
    assert.equal(before.actions.resolutionRequested[0]?.number,17);
    assert.equal(before.actions.resolutionRequested[0]?.nextAction,'Return to conversation');
    assert.deepEqual(before.actions.needsResolution,[]);
    const arrival=await project([item(red),ready(correction)],[red],[incoming(correction)],failureEvidence);
    assert.equal(arrival.links[0]?.state,'received — new');
    assert.equal(arrival.links[0]?.target.number,17);
    assert.ok(arrival.outstanding.some(i=>i.session===red.session));
    assert.equal(arrival.actions.resolutionReceived[0]?.filename,'repair.zip');
    assert.deepEqual(arrival.actions.resolutionReceived[0]?.resolves,[17]);
    assert.equal(arrival.actions.incoming.length+arrival.actions.needsResolution.length+arrival.actions.resolutionRequested.length,0);
    const failed=await project([item(red),item(correction)],[correction,red],[],failureEvidence);
    assert.equal(failed.links[0]?.state,'received — check failed');
    assert.ok(failed.outstanding.some(i=>i.session===red.session));
    assert.deepEqual(failed.actions.needsResolution.map(i=>i.number),[42]);
    assert.equal(failed.actions.needsResolution[0]?.nextAction,'task resolve 42');
    assert.deepEqual(failed.actions.resolutionRequested,[]);
    const next=await project([item(red),item(correction),ready(fixed)],[correction,red],[incoming(fixed)],failureEvidence);
    assert.equal(next.actions.resolutionReceived.length,1);
    assert.deepEqual(next.actions.resolutionReceived[0]?.resolves.sort((a,b)=>a-b),[17,42]);
    assert.deepEqual(next.actions.needsResolution,[]);
    const final=await project([item(red),item(correction)],[fixed,correction,red],[],[{revision:fixed.revision!,session:fixed.session,state:'passed'},...failureEvidence]);
    assert.deepEqual(final.outstanding,[]);
    assert.equal(final.links.filter(l=>l.state==='verified').length,2);
    assert.ok(final.links.some(l=>l.state==='received — check failed'));
});

test('ignore attaches only to the exact attempt and check session even when the number stays the same',()=>{
    const ignored={...request,copied:false,ignored:true};
    const newer={...red,session:'newer',manifest:manifest('red',2)};
    const rows=[item(red),item(newer),{...item(newer),session:'later-check',deliverySession:newer.session}];
    identifyAttention(rows,[newer,red],[ignored]);
    assert.equal(rows[0]?.investigationResult?.ignored,ignored);
    assert.equal(rows[1]?.number,17);assert.equal(rows[1]?.investigationResult?.request,undefined);
    assert.equal(rows[2]?.number,17);assert.equal(rows[2]?.investigationResult?.request,undefined);
    const actions=attentionActions(rows,[]);
    assert.equal(actions.ignored.length,1);
    assert.deepEqual(actions.needsResolution.map(a=>a.session),['newer','later-check']);
});

test('attention gets patch numbers only from retained session evidence',()=>{
    const unrecorded=ready(red);
    identifyAttention([unrecorded],[],[request]);
    assert.equal(unrecorded.number,undefined);
    assert.equal(unrecorded.key,undefined);
    assert.equal(unrecorded.investigationResult?.request,undefined);
    const recorded=ready(red);
    identifyAttention([recorded],[red],[request]);
    assert.equal(recorded.number,17);
    assert.equal(recorded.key,red.key);
    assert.equal(recorded.investigationResult?.request,undefined);
});

test('a no-change investigation ends only its exact scoped request, not the outstanding failure',()=>{
    const scoped={...request,failureIds:['compile-a'],checkedRevision:red.revision,sourceRevision:red.revision};
    const receipt:ResolutionActivity={...scoped,session:'investigation',copied:false,noChange:{requestSession:scoped.session,reason:'No change warranted'}};
    const matching:AttentionItem={...item(red),failureIds:['compile-a']};
    const independent:AttentionItem={...item(red),failureIds:['compile-b']};
    identifyAttention([matching,independent],[red],[receipt,scoped]);
    assert.equal(matching.investigationResult?.noChange,receipt);
    assert.equal(matching.investigationResult?.state,'no-change');
    assert.equal(independent.investigationResult?.noChange,undefined);
    assert.equal(independent.investigationResult?.state,'unrequested');
    const view={items:[matching,independent],history:[red]};
    assert.equal(nextUnrequestedFailure(view),independent);
    assert.equal(selectFailure({items:[matching],history:[red]},'17'),matching);
    const actions=attentionActions(view.items,[]);
    assert.deepEqual(actions.needsResolution.map(a=>a.number),[17]);
    assert.match(actions.needsAttention[0]!.status,/investigated, no change/);
    assert.match(actions.needsAttention[0]!.nextAction,/laoban admin log --failure/);
    // New observation, revised checked tree or an expanded scope are new work.
    for(const changed of [
        {...item(red),session:'later-check',failureIds:['compile-a']},
        {...item(red),checkedRevision:'b'.repeat(40),failureIds:['compile-a']},
        {...item(red),failureIds:['compile-a','compile-b']}
    ] satisfies AttentionItem[]){
        identifyAttention([changed],[red],[receipt,scoped]);
        assert.equal(changed.investigationResult?.noChange,undefined);
        assert.equal(nextUnrequestedFailure({items:[changed],history:[red]}),changed);
    }
    assert.equal(nextUnrequestedFailure({items:[matching],history:[red]}),undefined);
    // The developer already went around the loop once before upgrading.
    // A duplicate clipboard handover cannot erase the earlier conclusion.
    const duplicate={...scoped,session:'duplicate'};
    identifyAttention([matching],[red],[duplicate,receipt,scoped]);
    assert.equal(matching.investigationResult?.noChange,receipt);
    assert.equal(nextUnrequestedFailure({items:[matching],history:[red]}),undefined);
    const refreshed={...duplicate,sourceRevision:'c'.repeat(40)};
    identifyAttention([matching],[red],[refreshed,receipt,scoped]);
    assert.equal(matching.investigationResult?.noChange,undefined);
    assert.equal(matching.investigationResult?.request,refreshed);
});

test('modern correction proof is retained once and cannot hide an independent open scope',async()=>{
    const response={...fixed,manifest:{...fixed.manifest!,resolves:[ref(red)]}};
    const target=ref(red);
    const assessment={target,response:{session:response.session,key:response.key,number:response.number,revision:response.revision!},
        failureSession:red.session,failureIds:['scope-a'],proof:{session:'later-check',revision:response.revision!}};
    const history=[response,red];
    const links=await resolutionLinks(history,[],[],[],async()=>{throw Error('Do not recalculate modern proof');},[assessment]);
    assert.equal(links[0]?.proof,assessment.proof);
    assert.equal(links[0]?.state,'verified');
    const {proof:_proof,...pending}=assessment;
    const legacyGreen:Verification={revision:response.revision!,session:response.session,state:'passed'};
    const unproved=await resolutionLinks(history,[],[],[legacyGreen],async()=>true,[pending]);
    assert.equal(unproved[0]?.state,'received — verification inconclusive');
    // An unbound scoped request cannot fall back to whole-revision success.
    const ambiguous={...request,checkedRevision:red.revision,failureIds:['old-ambiguous-id']};
    const unbound=await resolutionLinks(history,[ambiguous],[],[legacyGreen],async()=>true,[]);
    assert.equal(unbound[0]?.state,'received — verification inconclusive');
    const plan:ResolutionPlan={verificationAssessment:assessVerification([],revisionAncestry({head:'checked',complete:true,revisions:[]})),investigationAssessments:[],head:response.revision!,headVerification:'partial',outstandingChecks:[],verified:[],failures:[],
        corrections:[pending],pendingCorrections:[pending],investigationQueue:[],rebases:[],ignoredRebases:[],unverified:[],historicalSessions:[],recommended:[]};
    const waiting=item(red);
    identifyAttention([waiting],history,[]);
    const projected=resolveAttention([waiting],history,unproved,plan);
    assert.equal(projected.outstanding[0]?.correction,pending);
    assert.equal(attentionActions(projected.outstanding,projected.links).resolutionReceived[0]?.status,'correction #43 integrated — verify scope');
    const independent={...item(red),failureIds:['scope-b']};
    identifyAttention([independent],history,[]);
    const remaining=resolveAttention([independent],history,links,{...plan,corrections:[assessment],pendingCorrections:[]});
    assert.equal(remaining.outstanding[0]?.correction,undefined);
    assert.equal(nextUnrequestedFailure({items:remaining.outstanding,history}),independent);
});
