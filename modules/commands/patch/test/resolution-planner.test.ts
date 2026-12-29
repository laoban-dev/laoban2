import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {planResolution} from '../src/planner/resolution-planner';
import {standaloneCheckAttention} from '../src/planner/check-attention';
import {parseManifest} from '../src/delivery/manifest';
import {attentionActions,identifyAttention,nextUnrequestedFailure} from '../src/attention-actions';
import type {TaskPatch,ResolutionActivity} from '../src/task-activity';
import {formatResolutionPlan} from '../src/planner/format-plan';
import type {RevisionHistory} from '../src/planner/history';
import type {PlannerEvidence,IntegrationFact,VerificationFact,CheckFact,AdmissionFact,FailureIdentity} from '../src/evidence/contract';
import type {Evidence} from '@laoban/module-discovery';
import {deliveryFixture,runCli} from '../test-support/typed-fixture';

const sha=(n:number)=>n.toString(16).padStart(40,'0');
const known=<T>(value:T):Evidence<T>=>({kind:'known',value});
const missing={kind:'missing' as const,reasons:['Unavailable']};
const integration=(n:number,affected:string[]=['m']):IntegrationFact=>({session:'receive-'+n,key:'thread/change-'+n,number:n,attempt:1,revision:sha(n),parent:sha(n-1),paths:known(['m/test.ts']),affected:known(affected)});
const failure=(id:string,check='test',module='m'):FailureIdentity=>({id,check,module,stable:true});
const checks=(ids:string[],check='test',module='m'):CheckFact=>({check,module,outcome:ids.length?'failed':'passed',failures:known(ids.map(id=>failure(id,check,module)))});
const observed=(n:number,rows:CheckFact[],whole=true,session='check-'+n):VerificationFact=>({
    session,revision:sha(n),completed:'2026-12-26T00:00:'+String(n).padStart(2,'0')+'Z',
    outcome:rows.some(c=>c.outcome==='failed')?'failed':'passed',wholeProject:whole,checks:known(rows)
});
const blocked:CheckFact={check:'test',module:'m',outcome:'blocked',failures:missing};
const history=(head:number):RevisionHistory=>({head:sha(head),complete:true,revisions:Array.from({length:head-9},(_,i)=>({revision:sha(i+10),parents:i?[sha(i+9)]:[]}))});
const facts=(integrations:IntegrationFact[],verification:VerificationFact[],admissions:AdmissionFact[]=[]):PlannerEvidence=>({integrations,verification,admissions,investigations:[]});
const candidates=(p:ReturnType<typeof planResolution>,id:string)=>p.failures.find(f=>f.failure.id===id)?.candidates.map(c=>c.number);
test('Example A: A/B inherited, C introduced, compilation blocks tests without erasing failures',()=>{
    const e=facts([integration(12),integration(13),integration(14)],[observed(11,[checks([])]),observed(12,[checks(['A','B'])]),observed(13,[checks(['A','B','C'])]),observed(14,[checks(['compile'],'compile'),blocked])]);
    const p=planResolution(e,history(14));
    assert.deepEqual(candidates(p,'A'),[12]);assert.deepEqual(candidates(p,'B'),[12]);assert.deepEqual(candidates(p,'C'),[13]);
    assert.deepEqual(p.failures.map(f=>f.failure.id),['A','B','C','compile']);
    assert.equal(p.headVerification,'failed');
    assert.deepEqual(candidates(p,'compile'),[12,13,14]); // no earlier comparable compile pass in fixture
    assert.deepEqual(planResolution({...e,verification:[...e.verification].reverse(),integrations:[...e.integrations].reverse()},history(14)),p);
});
test('Example B: repeated compiler failure creates one investigation; later whole pass clears all',()=>{
    const rows=[observed(11,[checks([],'compile'),checks([])]),...([12,13,14].map(n=>observed(n,[checks(['compile'],'compile'),blocked])))];
    const e=facts([12,13,14,15].map(n=>integration(n)),rows);
    const p=planResolution(e,history(15));
    assert.equal(p.failures.length,1);assert.deepEqual(candidates(p,'compile'),[12]);
    assert.equal(p.headVerification,'unverified');assert.ok(p.recommended.some(a=>a.action==='retry'));
    assert.deepEqual(planResolution({...e,verification:[...rows,observed(15,[checks([],'compile'),checks([])])]},history(15)).failures,[]);
});
test('Example C: late historical result, rebase, fix forward, revert, and replacement attempt',()=>{
    const rebase:AdmissionFact={session:'rebase-13',key:'task/13',number:13,attempt:1,outcome:'rebase',revision:null,supersedes:[]};
    const late=observed(12,[checks(['A','B'])],true,'late');const rows=[observed(10,[checks([])]),observed(11,[checks(['A'])]),observed(14,[checks([])]),late];
    const e=facts([integration(11),integration(12),integration(14)],rows,[rebase]);
    const fixed=planResolution(e,history(14));
    assert.deepEqual(fixed.failures,[]);assert.deepEqual(fixed.rebases,[rebase]);
    const reverted=planResolution({...e,verification:[...rows,observed(15,[checks(['A'])])]},history(15));
    assert.deepEqual(reverted.failures[0]?.firstObserved,[sha(15)]);assert.equal(reverted.failures[0]?.confidence,'ambiguous');
    assert.ok(reverted.failures[0]?.otherRevisions.includes(sha(15)));
    const accepted={...rebase,session:'retry-13',attempt:2,outcome:'integrated' as const,revision:sha(16)};
    const complete=planResolution({...e,verification:[...rows,observed(15,[checks(['A'])])],admissions:[rebase,accepted]},history(16));
    assert.deepEqual(complete.rebases,[]);assert.equal(complete.failures.length,1);
    assert.deepEqual(planResolution({...e,verification:[...rows].reverse()},history(14)),fixed);
});
test('revision-specific impact narrows a batch even when graphs change or other deliveries lack evidence',()=>{
    const e=facts([integration(12,['m']),integration(13,['other']),integration(14,['m'])],[observed(11,[checks([])]),observed(14,[checks(['A'])])]);
    assert.deepEqual(candidates(planResolution(e,history(14)),'A'),[12,14]);
    const partial=observed(15,[checks([],'test','other')],false);
    const p=planResolution({...e,verification:[...e.verification,partial]},history(15));
    assert.equal(p.headVerification,'partial');assert.equal(p.failures.length,1);
    const changed=planResolution({...e,integrations:[integration(12),integration(13,['other']),integration(14)]},history(14));
    assert.deepEqual(candidates(changed,'A'),[12,14]);
    assert.equal(changed.failures[0]?.confidence,'plausible');
    assert.deepEqual(changed.failures[0]?.excludedCandidates.map(c=>c.number),[13]);
    const widened=planResolution({...e,integrations:[integration(12),{...integration(13,['other']),affected:missing},integration(14)]},history(14));
    assert.deepEqual(candidates(widened,'A'),[12,14]);assert.equal(widened.failures[0]?.confidence,'ambiguous');
    assert.deepEqual(widened.failures[0]?.uncertainCandidates.map(c=>[c.number,c.reason]),[[13,'missing-impact']]);
    assert.equal(widened.failures[0]?.actionability,'investigate');
    assert.ok(widened.recommended.some(a=>a.action==='investigate'));
    assert.equal(widened.headSession,'check-14');
});
test('module attribution retains known leads, distinguishes project-wide validation and does not invent a last comparable pass',()=>{
    const integrations=[
        {...integration(11),affected:missing},
        {...integration(12,['m','other']),fullValidation:true,changed:['other']},
        {...integration(13,['other']),fullValidation:false,changed:['other']},
        {...integration(14,['m','other']),fullValidation:false,changed:['other']},
        {...integration(15,['m','other']),fullValidation:true,changed:['m']},
        integration(16) // after first observation, cannot have introduced the failure
    ];
    const failed=observed(15,[checks(['A'])]);
    const e=facts(integrations,[failed,observed(16,[checks(['A'])])]);
    const plan=planResolution(e,history(16)),f=plan.failures[0]!;
    assert.deepEqual(f.candidates.map(c=>c.number),[14,15]);
    assert.deepEqual(f.uncertainCandidates.map(c=>[c.number,c.reason]),[[11,'missing-impact'],[12,'project-wide-validation']]);
    assert.deepEqual(f.excludedCandidates.map(c=>c.number),[13]);
    assert.ok(f.attributionGaps.includes('no-comparable-pass'));
    assert.equal(f.confidence,'ambiguous');
    assert.equal(f.actionability,'investigate');
    assert.match(formatResolutionPlan('@test/project',plan,true),/project-wide-validation/);
    assert.match(formatResolutionPlan('@test/project',plan,true),/Outside recorded impact: #13/);
    const pendingRequest={session:'request-15',targetSession:failed.session,key:integrations[4]!.key,number:15,kind:'requested' as const,
        checkedRevision:failed.revision,sourceRevision:failed.revision,failureIds:['A']};
    const receipt={...pendingRequest,session:'receipt-15',kind:'no-change' as const,requestSession:pendingRequest.session,evidence:'No contribution'};
    const after=planResolution({...e,investigations:[pendingRequest,receipt]},history(16));
    assert.ok(after.recommended.some(r=>r.action==='investigate'));
    assert.equal(after.failures.length,1);
    const otherRequest={...pendingRequest,session:'request-14',key:integrations[3]!.key,number:14};
    const exhausted=planResolution({...e,investigations:[pendingRequest,receipt,otherRequest]},history(16));
    assert.ok(!exhausted.recommended.some(r=>r.action==='investigate'));
    assert.equal(exhausted.failures.length,1);
    assert.match(formatResolutionPlan('@test/project',exhausted),/already commissioned/);
    assert.deepEqual(planResolution({...e,integrations:[...integrations].reverse()},history(16)),plan);
});

test('a shared failure routes to a recorded module lead despite missing impact and a later non-causal delivery',()=>{
    const module='@laoban/command-workflows';
    const quality={id:'quality-ratchets',title:'Quality Ratchets'};
    const patchesTask={id:'tasks-and-patchs',title:'Tasks and Patchs'};
    const make=(n:number,number:number,task:typeof quality,affected:string[]):IntegrationFact=>({...integration(n,affected),number,task,key:task.id+'/change-'+number});
    const old={...make(11,201,{id:'speeding-up-test',title:'Speeding up test'},[]),affected:missing};
    const lead=make(12,202,quality,[module]);
    const unrelated=make(13,203,{id:'fixing-publish',title:'Fixing Publish'},['@laoban/command-publish']);
    const broad={...make(14,204,patchesTask,[module]),fullValidation:true,changed:['@laoban/command-patch']};
    const later=make(15,205,patchesTask,[module]);
    const integrations=[old,lead,unrelated,broad,later];
    const batch={revision:broad.revision,session:broad.session,members:[lead,unrelated,broad].map(i=>({revision:i.revision,session:i.session,filename:i.number+'.zip'}))};
    const original={...observed(14,[checks(['architecture-quality'],'test:2',module)],true,broad.session),batch};
    const repeat=observed(15,[checks(['architecture-quality'],'test:2',module)],true,later.session);
    const evidence=facts(integrations,[original,repeat]);
    const plan=planResolution(evidence,history(15));
    const historyRows:TaskPatch[]=integrations.map(i=>({key:i.key,number:i.number,session:i.session,revision:i.revision,filename:i.number+'.zip',
        manifest:parseManifest({version:1,project:'@test/project',baseRevision:i.parent,thread:i.task,change:{id:'change-'+i.number,attempt:1}}),
        state:'check failed',started:null,completed:null})).reverse();
    const project=()=>standaloneCheckAttention({revision:broad.revision,state:'failed',session:broad.session,batch},plan,historyRows);
    const items=project();
    assert.deepEqual(items.map(i=>i.number),[202]);
    assert.equal(nextUnrequestedFailure({items,history:historyRows})?.title,'Quality Ratchets');
    assert.deepEqual(standaloneCheckAttention({revision:later.revision,state:'failed',session:later.session},plan,historyRows),[]);
    const request:ResolutionActivity={session:'request',targetSession:broad.session,key:lead.key,number:lead.number,filename:'202.zip',
        copied:true,failureIds:['architecture-quality'],checkedRevision:broad.revision,sourceRevision:later.revision,started:null,completed:null};
    const receipt:ResolutionActivity={...request,session:'receipt',copied:false,noChange:{requestSession:'request',reason:'No defect attributable'}};
    identifyAttention(items,historyRows,[receipt,request]);
    assert.equal(nextUnrequestedFailure({items,history:historyRows}),undefined);
    assert.equal(attentionActions(items,[],historyRows).needsAttention[0]?.number,202);
    assert.equal(plan.failures.length,1);
    assert.match(formatResolutionPlan('@test/project',plan),/Next: laoban task resolve/);
});

test('investigation receipts are evidence, not suppression; unreachable observations are historical',()=>{
    const e=facts([integration(12)],[observed(11,[checks([])]),observed(12,[checks(['A'])]),observed(15,[checks([])])]);
    const p=planResolution({...e,investigations:[{session:'receipt',targetSession:'check-12',key:'thread/change-12',number:12,kind:'no-change',evidence:'diff reviewed'}]},history(12));
    assert.equal(p.failures.length,1);assert.equal(p.failures[0]?.investigations[0]?.kind,'no-change');assert.deepEqual(p.historicalSessions,['check-15']);
    assert.ok(p.recommended.some(a=>a.action==='investigate'));
});
test('inconclusive and pending observations cannot establish a pass; later same-revision pass can',()=>{
    const fail=observed(12,[checks(['A'])]),later={...fail,session:'later',completed:'2026-12-26T00:01:00Z',outcome:'inconclusive' as const,checks:missing};
    const e=facts([integration(12)],[observed(11,[checks([])]),fail,later]);
    assert.equal(planResolution(e,history(12)).failures.length,1);
    const pass={...observed(12,[checks([])]),session:'pass',completed:'2026-12-26T00:02:00Z'};
    assert.deepEqual(planResolution({...e,verification:[...e.verification,pass]},history(12)).failures,[]);
});
test('diagnostic CLI is read-only against real sessions; existing status and Git unchanged',async t=>{
    const f=await deliveryFixture(runCli,t);await f.make();await f.ok('receive');
    const before=f.sha(),git=f.git('status','--porcelain'),dir=join(f.root,'.laoban','sessions'),sessions=await readdir(dir);
    const result=await runCli(f.root,['patch','plan','--json']);
    assert.equal(result.status,0,result.stderr+result.stdout);
    const json=JSON.parse(result.stdout);
    assert.equal(json.plan.head,before);assert.equal(json.evidence.integrations.length,1);
    assert.equal(json.evidence.integrations[0].affected.kind,'missing');
    assert.equal(f.sha(),before);assert.equal(f.git('status','--porcelain'),git);
    assert.deepEqual(await readdir(dir),sessions);assert.match(await f.ok('status'),/HEAD .* — PASSED/);
});

test('historical incomplete evidence produces one verification recommendation, not an investigation storm',()=>{
    const old=Array.from({length:39},(_,i)=>({...observed(i+11,[]),outcome:'failed' as const,checks:missing}));
    const pending={...observed(50,[]),completed:null,outcome:'pending' as const,checks:missing};
    const integrations=Array.from({length:40},(_,i)=>({...integration(i+11),affected:missing}));
    const e=facts(integrations,[...old,pending]);
    const plan=planResolution(e,history(50));
    assert.equal(plan.failures.length,39);
    assert.ok(plan.failures.every(f=>f.actionability==='insufficient-evidence'&&f.candidates.length===0));
    assert.deepEqual(plan.recommended,[{action:'wait',reference:sha(50)}]);
    const summary=formatResolutionPlan('@test/project',plan);
    assert.match(summary,/39 unresolved failure observation/);
    assert.ok(summary.split('\n').length<14);
    assert.doesNotMatch(summary,/Candidates:|INVESTIGATE/);
    assert.match(formatResolutionPlan('@test/project',plan,true),/INSUFFICIENT EVIDENCE/);
    const failedHead=planResolution(facts(integrations,old),history(49));
    assert.deepEqual(failedHead.recommended,[{action:'inspect',reference:sha(49)}]);
    const partial=observed(50,[checks([])],false);
    assert.equal(planResolution(facts(integrations,[...old,partial]),history(50)).failures.length,39);
    const verified=planResolution(facts(integrations,[...old,observed(50,[checks([])])]),history(50));
    assert.equal(verified.failures.length,0);assert.deepEqual(verified.recommended,[]);
});

test('attribution requires comparable symptom and recorded impact; actionable failures stay visible',()=>{
    const e=facts([integration(12),{...integration(13),affected:missing}],[observed(11,[checks([])]),observed(12,[checks(['A'])]),observed(13,[checks(['A','B'])])]);
    const plan=planResolution(e,history(13));
    assert.equal(plan.failures.find(f=>f.failure.id==='A')?.actionability,'investigate');
    assert.equal(plan.failures.find(f=>f.failure.id==='B')?.actionability,'insufficient-evidence'); // #12's check demonstrated B was absent
    const missingImpact=planResolution({...e,integrations:e.integrations.map(i=>({...i,affected:missing}))},history(13));
    assert.ok(missingImpact.failures.every(f=>f.actionability==='insufficient-evidence'));
    assert.ok(!missingImpact.recommended.some(r=>r.action==='investigate'));
    assert.match(formatResolutionPlan('@test/project',plan),/Investigate \(1\)/);
});

test('ignore is exact human acceptance, never a pass or a resurrection of an old attempt',()=>{
    const task={id:'thread',title:'Tasks and Patchs'};
    const attempt=(n:number,session:string):AdmissionFact=>({session,key:'thread/change-12',number:12,attempt:n,outcome:'rebase',revision:null,supersedes:[],task});
    const first=attempt(1,'first'),second=attempt(2,'second'),third=attempt(3,'third');
    const ignore={session:'ignore',targetSession:second.session,key:second.key,number:second.number,kind:'ignored' as const};
    const e={...facts([],[],[first,second]),investigations:[ignore]};
    const p=planResolution(e,history(12));
    assert.deepEqual(p.rebases,[]);assert.deepEqual(p.ignoredRebases,[second]);
    assert.equal(p.headVerification,'unverified');
    assert.ok(!p.recommended.some(a=>a.action==='rebase'));
    assert.match(formatResolutionPlan('@test/project',p),/Ignored: 1 rebase/);
    assert.doesNotMatch(formatResolutionPlan('@test/project',p),/change-12/);
    assert.match(formatResolutionPlan('@test/project',p,true),/#12 Tasks and Patchs — change-12/);
    for(const wrong of [{...ignore,key:'other/change'},{...ignore,number:999},{...ignore,targetSession:first.session},{...ignore,kind:'no-change' as const}]){
        assert.deepEqual(planResolution({...e,investigations:[wrong]},history(12)).rebases,[second]);
    }
    assert.deepEqual(planResolution({...e,admissions:[first,second,third]},history(12)).rebases,[third]);
    assert.deepEqual(planResolution({...e,admissions:[first,second,{...second,session:'second-later'}]},history(12)).rebases,[{...second,session:'second-later'}]);
});

test('ignoring a failed observation retains evidence; later observation requires attention again',()=>{
    const i=integration(12);
    const failureAt=observed(12,[checks(['A'])],true,i.session);
    const ignore={session:'accept',targetSession:i.session,key:i.key,number:i.number,kind:'ignored' as const};
    const e={...facts([i],[observed(11,[checks([])]),failureAt]),investigations:[ignore]};
    const p=planResolution(e,history(12));
    assert.equal(p.headVerification,'failed');assert.equal(p.failures[0]?.actionability,'ignored');
    assert.equal(p.failures[0]?.investigations[0]?.kind,'ignored');assert.ok(!p.recommended.some(r=>r.action==='investigate'));
    const repeat={...failureAt,session:'later-check',completed:'2026-12-27T00:01:00Z'};
    assert.equal(planResolution({...e,verification:[...e.verification,repeat]},history(12)).failures[0]?.actionability,'investigate');
    const retry={...repeat,delivery:{session:repeat.session,key:i.key,number:i.number}};
    const retryIgnore={...ignore,targetSession:repeat.session};
    assert.equal(planResolution({...e,verification:[...e.verification,retry],investigations:[ignore,retryIgnore]},history(12)).failures[0]?.actionability,'ignored');
    const other=integration(13);
    const batch={revision:other.revision,session:other.session,members:[{session:i.session,revision:i.revision,filename:'a.zip'},{session:other.session,revision:other.revision,filename:'b.zip'}]};
    const shared={...observed(13,[checks(['A'])],true,other.session),batch};
    const sharedEvidence={...facts([i,other],[observed(11,[checks([])]),shared]),investigations:[ignore]};
    assert.equal(planResolution(sharedEvidence,history(13)).failures[0]?.actionability,'investigate');
    assert.equal(planResolution({...sharedEvidence,investigations:[ignore,{...ignore,targetSession:other.session,key:other.key,number:other.number}]},history(13)).failures[0]?.actionability,'ignored');
});

test('group unchecked integrations by task identity, not title, and clear only on recorded checks',()=>{
    const task={id:'thread',title:'Tasks and Patchs'},sameTitle={id:'second-task',title:'Tasks and Patchs'};
    const i={...integration(12),task},j={...integration(13),task},k={...integration(14),key:'second-task/change-14',task:sameTitle};
    const pending={...observed(14,[],false,k.session),completed:null,outcome:'pending' as const,checks:missing};
    const e=facts([i,j,k],[pending]);
    const p=planResolution(e,history(14));
    assert.equal(p.unverified.length,3);
    const text=formatResolutionPlan('@test/project',p);
    assert.equal(text.match(/^  Tasks and Patchs$/gm)?.length,2);
    assert.match(text,/    #12 change-12/);assert.match(text,/    #13 change-13/);assert.match(text,/    #14 change-14/);
    assert.match(text,/no completed result recorded/);
    assert.equal(planResolution({...e,verification:[...e.verification,observed(14,[checks([])],false)]},history(14)).unverified.length,2);
    assert.equal(planResolution({...e,verification:[...e.verification,observed(14,[checks([])])]},history(14)).unverified.length,0);
    const batch={revision:j.revision,session:j.session,members:[{session:i.session,revision:i.revision,filename:'a.zip'},{session:j.session,revision:j.revision,filename:'b.zip'}]};
    const checked={...observed(13,[checks(['A'])],true,j.session),batch};
    assert.deepEqual(planResolution({...e,verification:[pending,checked]},history(14)).unverified.map(x=>x.number),[14]);
});

test('real ignore receipt removes rebase from plan and title is retained in full evidence',async t=>{
    const f=await deliveryFixture(runCli,t);await f.make('conflict.zip');
    await f.put('source.txt','different human edit\n');f.git('add','source.txt');f.git('commit','-qm','human edit');
    const result=await f.bad('receive');assert.match(result.stdout,/REBASE REQUIRED/);
    const before=JSON.parse(await f.ok('plan','--json')) as {plan:{rebases:AdmissionFact[]}};
    const number=before.plan.rebases[0]!.number;
    assert.match(await f.ok('plan'),/#\d+ Review — first/);
    const ignored=await runCli(f.root,['task','ignore',String(number)]);
    assert.equal(ignored.status,0,ignored.stderr+ignored.stdout);
    assert.doesNotMatch(await f.ok('plan'),/Rebase required/);
    assert.match(await f.ok('plan'),/Ignored: 1 rebase/);
    assert.match(await f.ok('plan','--full'),/#\d+ Review — first/);
});

test('real deferred receive shows task once and a full check clears the pending list',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.make('first.zip',{},'source.txt');
    await f.make('second.zip',{change:{id:'second',attempt:1}},'other.txt');
    await f.ok('receive','--defer-check');
    const text=await f.ok('plan');
    assert.match(text,/Awaiting verification \(2\)/);
    assert.equal(text.match(/^  Review$/gm)?.length,1);
    assert.match(text,/#\d+ first/);assert.match(text,/#\d+ second/);
    const checked=await runCli(f.root,['check','--all','--build','--local']);
    assert.equal(checked.status,0,checked.stderr+checked.stdout);
    assert.doesNotMatch(await f.ok('plan'),/Awaiting verification/);
});

test('a historical whole pass verifies only its ancestors; a later pending head does not erase the evidence',()=>{
    const pending={...observed(14,[]),completed:null,outcome:'pending' as const,checks:missing};
    const e=facts([integration(12),integration(13),integration(14)],[observed(13,[checks([])]),pending]);
    const plan=planResolution(e,history(14));
    assert.deepEqual(plan.verified.map(d=>d.revision),[sha(13),sha(12)]);
    assert.deepEqual(plan.unverified.map(d=>d.revision),[sha(14)]);
    assert.equal(plan.headVerification,'pending');
    assert.deepEqual(plan.outstandingChecks.map(v=>v.session),['check-14']);
});

test('a corrective response is not itself a pass; missing, blocked, stale and repeated observations remain distinct',()=>{
    const old=integration(12),ref={session:old.session,key:old.key,number:old.number};
    const response={...integration(13),resolves:[ref]};
    const original={...observed(12,[checks(['inventory'])],true,old.session),delivery:ref};
    const migration=observed(14,[checks(['migration'],'test','other'),blocked]);
    const before=facts([old,response],[original,migration]);
    const waiting=planResolution(before,history(14));
    assert.equal(waiting.corrections.length,1);
    assert.equal(waiting.pendingCorrections[0],waiting.corrections[0]);
    assert.equal(waiting.corrections[0]?.proof,undefined);
    assert.deepEqual(waiting.failures.map(f=>f.failure.id),['migration']);
    const passedScope=observed(14,[checks([]),checks(['migration'],'test','other')]);
    const checked=planResolution({...before,verification:[original,passedScope]},history(14));
    assert.equal(checked.headVerification,'failed');
    assert.deepEqual(checked.corrections[0]?.proof,{session:'check-14',revision:sha(14)});
    assert.deepEqual(checked.pendingCorrections,[]);
    assert.deepEqual(checked.failures.map(f=>f.failure.id),['migration']);
    const again=planResolution({...before,verification:[original,passedScope,observed(15,[checks(['inventory'])])]},history(15));
    assert.deepEqual(again.failures.find(f=>f.failure.id==='inventory')?.observedSessions,['check-15']);
    const wrong=planResolution({...before,integrations:[old,{...response,resolves:[{...ref,number:99}]}]},history(14));
    assert.equal(wrong.corrections.length,0);
    assert.ok(wrong.failures.some(f=>f.failure.id==='inventory'));
    const stale=planResolution({...before,verification:[original,observed(11,[checks([])]),migration]},history(14));
    assert.equal(stale.corrections[0]?.proof,undefined);
});

test('a corrective delivery with a different execution plan retires a historical module-report failure',()=>{
    const old=integration(12),ref={session:old.session,key:old.key,number:190};
    const response={...integration(13),number:208,resolves:[ref]};
    const legacy='v1:'+'a'.repeat(64),current='v2:'+'b'.repeat(64);
    const scope=JSON.stringify(['modules/commands/workflows','test-results.json']);
    const symptom={...failure('architecture-quality.test.mjs'),'definition':legacy,reportScope:scope};
    const original={...observed(12,[{...checks([]),outcome:'failed',definition:legacy,reportScope:scope,failures:known([symptom])}],true,old.session),delivery:ref};
    const passed={...checks([]),definition:current,reportScope:scope};
    const initial=facts([{...old,number:190},response],[original]);
    const before=planResolution(initial,history(13));
    assert.equal(before.corrections[0]?.proof,undefined);
    const result=planResolution({...initial,verification:[original,observed(13,[passed],false,response.session)]},history(13));
    assert.deepEqual(result.corrections[0]?.proof,{session:response.session,revision:response.revision});
    assert.doesNotMatch(formatResolutionPlan('@test/project',result,false),/Corrections awaiting verification/);
    const absent=planResolution({...initial,verification:[original,observed(13,[{...passed,reportScope:'different'}],false)]},history(13));
    assert.equal(absent.corrections[0]?.proof,undefined);
});

test('standalone check attention identifies actual candidates, not the last committed patch',()=>{
    const integrations=[integration(12),integration(13,['other'])];
    const observations=[observed(11,[checks([])]),observed(13,[checks(['A'])])];
    const plan=planResolution(facts(integrations,observations),history(13));
    const patches=integrations.map(i=>({key:i.key,number:i.number,session:i.session,revision:i.revision,
        manifest:parseManifest({version:1,project:'@test/project',baseRevision:sha(11),thread:{id:'thread',title:'Review'},change:{id:'change-'+i.number,attempt:1}}),
        filename:i.number+'.zip',state:'check pending',started:null,completed:null})).reverse();
    const check={revision:sha(13),state:'failed' as const,session:'check-13'};
    const action=standaloneCheckAttention(check,plan,patches);
    assert.equal(action.length,1);
    assert.equal(action[0]?.number,12);
    assert.equal(action[0]?.filename,'12.zip');
    assert.equal(action[0]?.session,'check-13');
    assert.equal(action[0]?.deliverySession,'receive-12');
    assert.equal(action[0]?.checkedRevision,sha(13));
    assert.equal(attentionActions(action,[]).needsResolution[0]?.nextAction,'task resolve 12');
    const insufficient=planResolution(facts([{...integration(12),affected:missing},integration(13,['other'])],observations),history(13));
    const unknown=standaloneCheckAttention(check,insufficient,patches);
    assert.equal(unknown.length,1);
    assert.equal(unknown[0]?.number,undefined);
    assert.equal(unknown[0]?.thread,undefined);
    assert.equal(attentionActions(unknown,[]).needsAttention[0]?.nextAction,'laoban admin log --failure --session check-13 --clip');
    assert.equal(standaloneCheckAttention(check,undefined,patches)[0]?.number,undefined);
    const repeated=planResolution(facts(integrations,[...observations,observed(14,[checks(['A'])])]),history(14));
    assert.equal(standaloneCheckAttention(check,repeated,patches)[0]?.number,12);
    assert.deepEqual(standaloneCheckAttention({revision:sha(14),state:'failed',session:'check-14'},repeated,patches),[]);
});

test('shared verification routes each independent symptom and a correction retires only its commissioned scope',()=>{
    const a=integration(12),b=integration(13,['other']);
    const batch={revision:b.revision,session:b.session,members:[{session:a.session,revision:a.revision,filename:'a.zip'},{session:b.session,revision:b.revision,filename:'b.zip'}]};
    const original={...observed(13,[checks(['A']),checks(['B'],'test','other')],true,b.session),batch};
    const prior=observed(11,[checks([]),checks([],'test','other')]);
    const request={session:'request-13',targetSession:b.session,key:a.key,number:a.number,kind:'requested' as const,
        failureIds:['A'],sourceRevision:b.revision,checkedRevision:b.revision};
    const response={...integration(14),session:'response-14',resolves:[{session:b.session,key:a.key,number:a.number}]};
    const initial=facts([a,b],[prior,original]);
    const plan=planResolution(initial,history(13));
    assert.deepEqual(candidates(plan,'A'),[12]);assert.deepEqual(candidates(plan,'B'),[13]);
    const patches=[a,b].map(i=>({key:i.key,number:i.number,session:i.session,revision:i.revision,
        manifest:parseManifest({version:1,project:'@test/project',baseRevision:sha(11),thread:{id:'thread',title:'Review'},change:{id:'change-'+i.number,attempt:1}}),
        filename:i.number+'.zip',state:'check failed',started:null,completed:null}));
    const actions=standaloneCheckAttention({revision:b.revision,state:'failed',session:b.session,batch},plan,patches);
    assert.deepEqual(actions.map(i=>[i.number,i.session,i.failureIds]),[[12,b.session,['A']],[13,b.session,['B']]]);
    const awaiting=planResolution({...initial,integrations:[a,b,response],investigations:[request]},history(14));
    assert.deepEqual(awaiting.failures.map(f=>f.failure.id),['B']);
    assert.deepEqual(awaiting.corrections[0]?.failureIds,['A']);
    assert.equal(awaiting.corrections[0]?.proof,undefined);
    const proof=observed(14,[checks([]),checks(['B'],'test','other')]);
    const verified=planResolution({...initial,integrations:[a,b,response],investigations:[request],verification:[prior,original,proof]},history(14));
    assert.equal(verified.corrections[0]?.proof?.session,proof.session);
    assert.deepEqual(verified.failures.map(f=>f.failure.id),['B']);
    const unscoped=planResolution({...initial,integrations:[a,b,response]},history(14));
    assert.equal(unscoped.corrections.length,0);
    assert.deepEqual(unscoped.failures.map(f=>f.failure.id),['A','B']);
    const ambiguous=planResolution({...initial,integrations:[a,b,response],investigations:[request,{...request,session:'request-13b',failureIds:['B']}]},history(14));
    assert.equal(ambiguous.corrections.length,0);
    assert.deepEqual(ambiguous.failures.map(f=>f.failure.id),['A','B']);
    const direct={...observed(13,[checks(['A']),checks(['B'],'test','other')],true,b.session),delivery:{session:b.session,key:b.key,number:b.number}};
    const directResponse={...response,resolves:[{session:b.session,key:b.key,number:b.number}]};
    const legacy=planResolution(facts([a,b,directResponse],[prior,direct]),history(14));
    assert.equal(legacy.corrections.length,0);
    assert.deepEqual(legacy.failures.map(f=>f.failure.id),['A','B']);
});

test('a correction deduplicates inherited failures on pre-correction revisions, not a fresh recurrence',()=>{
    const a=integration(12),ref={session:a.session,key:a.key,number:a.number};
    const old={...observed(12,[checks(['A'])],true,a.session),delivery:ref};
    const repeat=observed(13,[checks(['A'])]);
    const response={...integration(14),resolves:[ref]};
    const input=facts([a,integration(13),response],[observed(11,[checks([])]),old,repeat]);
    const waiting=planResolution(input,history(14));
    assert.deepEqual(waiting.failures,[]);
    assert.deepEqual(waiting.outstandingChecks.map(v=>v.session),[a.session]);
    const fresh=planResolution({...input,verification:[...input.verification,observed(14,[checks(['A'])])]},history(14));
    assert.deepEqual(fresh.failures[0]?.observedSessions,['check-14']);
    const recurrence=planResolution({...input,verification:[input.verification[0]!,old,observed(13,[checks([])]),observed(14,[checks(['A'])])]},history(14));
    assert.deepEqual(recurrence.failures[0]?.observedSessions,['check-14']);
});

test('last green bounds the investigation despite changed definitions; old failures remain historical evidence',()=>{
    const defined=(name:string,failed:boolean):CheckFact=>({check:'test',module:'m',definition:name,outcome:failed?'failed':'passed',
        failures:known(failed?[{...failure('A'),definition:name}]:[])});
    const old=observed(11,[defined('new',true)]);
    const green=observed(12,[defined('old',false)]);
    const partial=observed(13,[checks([],'test','other')],false);
    const failed=observed(15,[defined('new',true)]);
    const first={...integration(13),number:900,session:'2026-12-27-010-patch-receive',task:{id:'a',title:'Alpha'},key:'a/first'};
    const second={...integration(14),number:12,session:'2026-12-27-011-patch-receive',task:{id:'b',title:'Beta'},key:'b/second'};
    const third={...integration(15),number:5,session:'2026-12-27-012-patch-receive',task:first.task,key:'a/third'};
    const e=facts([integration(10),{...integration(11),affected:missing},integration(12),third,second,first],[old,green,partial,failed]);
    const p=planResolution(e,history(15)),f=p.failures[0]!;
    assert.deepEqual(f.lastKnownGood,[sha(12)]);
    assert.deepEqual(f.firstObserved,[sha(15)]);
    assert.deepEqual(f.observedAt,[sha(11),sha(15)]);
    assert.deepEqual(f.candidates.map(c=>c.number),[900,12,5]);
    assert.deepEqual(f.uncertainCandidates,[]);
    const text=formatResolutionPlan('@test/project',p);
    assert.match(text,/3 deliveries with recorded module impact; 0 uncertain; 0 outside impact/);
    assert.match(text,/Alpha — task resolve 900\n    #900 first\n    #5 third\n  Beta — task resolve 12/);
    assert.match(text,/Next: laoban task resolve 900/);
    assert.doesNotMatch(text,/#11/);
    const oldOnly=planResolution({...e,verification:[old,green,partial]},history(15));
    assert.equal(oldOnly.failures.length,1);
    assert.equal(oldOnly.failures[0]?.candidates.length,0);
    assert.equal(oldOnly.failures[0]?.actionability,'historical');
    assert.deepEqual(standaloneCheckAttention({revision:old.revision,session:old.session,state:'failed'},oldOnly,[]),[]);
    assert.ok(!oldOnly.recommended.some(r=>r.action==='investigate'));
    const request={session:'request',targetSession:failed.session,key:first.key,number:first.number,kind:'requested' as const,checkedRevision:failed.revision,failureIds:['A']};
    const advanced=formatResolutionPlan('@test/project',planResolution({...e,investigations:[request]},history(15)));
    assert.match(advanced,/Beta — task resolve 12[\s\S]*Alpha — task resolve 5/);
});

test('different report scopes for the same historical symptom have independent origins and candidates',()=>{
    const scope=(reportScope:string,failed:boolean):CheckFact=>({
        ...checks([]),definition:'v2:one',reportScope,outcome:failed?'failed':'passed',
        failures:known(failed?[{...failure('same-file'),definition:'v2:one',reportScope}]:[])
    });
    const first=observed(12,[scope('one',true),scope('two',false)]);
    const second=observed(13,[scope('one',true),scope('two',true)]);
    const base=facts([integration(12),integration(13)],[observed(11,[scope('one',false),scope('two',false)]),first,second]);
    const plan=planResolution(base,history(13));
    const one=plan.failures.find(f=>f.failure.reportScope==='one')!;
    const two=plan.failures.find(f=>f.failure.reportScope==='two')!;
    assert.equal(plan.failures.length,2);
    assert.deepEqual(one.firstObserved,[sha(12)]);
    assert.deepEqual(two.firstObserved,[sha(13)]);
    assert.deepEqual(two.candidates.map(c=>c.number),[13]);
    assert.equal(plan.verificationAssessment.diagnoses.size,2);
    const request={session:'request-12',targetSession:first.session,key:integration(12).key,number:12,
        kind:'requested' as const,checkedRevision:first.revision,sourceRevision:first.revision,failureIds:['same-file']};
    const requested=planResolution({...base,investigations:[request]},history(13));
    assert.deepEqual(requested.investigationQueue.flatMap(g=>g.members.map(m=>m.delivery.number)),[13]);
    const noChange={...request,session:'answer-12',kind:'no-change' as const,requestSession:request.session,evidence:'investigated'};
    const completed=planResolution({...base,investigations:[request,noChange]},history(13));
    assert.equal(completed.investigationAssessments.find(a=>a.delivery.number===12)?.assessment.state,'no-change');
    assert.deepEqual(completed.investigationQueue.flatMap(g=>g.members.map(m=>m.delivery.number)),[13]);
    assert.deepEqual(request.failureIds,['same-file']); // unchanged historical receipt
    // Two scopes present in the referenced observation: an old ID cannot
    // establish which was requested, even if one subsequently recovers.
    const ambiguous={...request,targetSession:second.session,key:integration(13).key,number:13,checkedRevision:second.revision};
    const ambiguousPlan=planResolution({...base,investigations:[ambiguous]},history(13));
    assert.ok(ambiguousPlan.investigationQueue.some(g=>g.members.some(m=>m.delivery.number===13)));
    const modernId=plan.investigationAssessments.find(a=>a.delivery.number===13)!.scope.failureIds![0]!;
    const exact=planResolution({...base,investigations:[{...ambiguous,failureIds:[modernId]}]},history(13));
    assert.ok(!exact.investigationQueue.some(g=>g.members.some(m=>m.delivery.number===13)));
    const correction={...integration(14),session:'response-14',resolves:[{number:13,key:integration(13).key,session:second.session}]};
    const input={...base,integrations:[...base.integrations,correction],verification:[...base.verification,observed(14,[scope('one',false),scope('two',true)])]};
    const unbound=planResolution({...input,investigations:[ambiguous]},history(14));
    assert.equal(unbound.corrections.length,0);
    const bound=planResolution({...input,investigations:[{...ambiguous,failureIds:[modernId]}]},history(14));
    assert.equal(bound.corrections.length,1);
    assert.equal(bound.corrections[0]?.proof,undefined);
    assert.deepEqual(bound.failures.map(f=>f.failure.reportScope),['two']); // recurrence on the response itself
});

test('many inherited observations retain proof but compute diagnostic bounds for the single origin',()=>{
    const passes=Array.from({length:100},(_,i)=>observed(i+10,[checks([])]));
    const failures=Array.from({length:50},(_,i)=>observed(i+110,[checks(['same'])]));
    const plan=planResolution(facts([integration(110)],[...passes,...failures]),history(159));
    assert.equal(plan.verificationAssessment.outstanding.length,50);
    assert.equal(plan.verificationAssessment.diagnoses.size,1);
    assert.equal(plan.failures.length,1);
    assert.deepEqual(plan.failures[0]?.firstObserved,[sha(110)]);
    assert.deepEqual(plan.failures[0]?.lastKnownGood,[sha(109)]);
});
