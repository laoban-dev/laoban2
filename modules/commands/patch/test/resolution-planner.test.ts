import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {planResolution} from '../src/planner/resolution-planner';
import {formatResolutionPlan} from '../src/planner/format-plan';
import type {RevisionHistory} from '../src/planner/history';
import type {PlannerEvidence,IntegrationFact,VerificationFact,CheckFact,AdmissionFact,FailureIdentity} from '../src/evidence/contract';
import type {Evidence,SnapshotGraph} from '@laoban/module-discovery';
import {deliveryFixture,runCli} from '../test-support/typed-fixture';

const sha=(n:number)=>n.toString(16).padStart(40,'0');
const known=<T>(value:T):Evidence<T>=>({kind:'known',value});
const missing={kind:'missing' as const,reasons:['Unavailable']};
const graph:SnapshotGraph={modules:[{name:'m',file:'m/module.laoban.yaml'},{name:'other',file:'other/module.laoban.yaml'}],edges:[]};
const integration=(n:number,affected:string[]=['m']):IntegrationFact=>({session:'receive-'+n,key:'thread/change-'+n,number:n,attempt:1,revision:sha(n),parent:sha(n-1),beforeGraph:known(graph),afterGraph:known(graph),paths:known(['m/test.ts']),affected:known(affected)});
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
test('complete impact narrows a wider batch; partial/unknown coverage and graph mutations widen',()=>{
    const e=facts([integration(12,['m']),integration(13,['other']),integration(14,['m'])],[observed(11,[checks([])]),observed(14,[checks(['A'])])]);
    assert.deepEqual(candidates(planResolution(e,history(14)),'A'),[12,14]);
    const partial=observed(15,[checks([],'test','other')],false);
    const p=planResolution({...e,verification:[...e.verification,partial]},history(15));
    assert.equal(p.headVerification,'partial');assert.equal(p.failures.length,1);
    const widened=planResolution({...e,integrations:[integration(12),{...integration(13,['other']),beforeGraph:missing},integration(14)]},history(14));
    assert.deepEqual(candidates(widened,'A'),[12,13,14]);assert.equal(widened.failures[0]?.confidence,'ambiguous');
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
    assert.ok(summary.split('\n').length<10);
    assert.doesNotMatch(summary,/Candidates:|INVESTIGATE/);
    assert.match(formatResolutionPlan('@test/project',plan,true),/INSUFFICIENT EVIDENCE/);
    const failedHead=planResolution(facts(integrations,old),history(49));
    assert.deepEqual(failedHead.recommended,[{action:'inspect',reference:sha(49)}]);
    const partial=observed(50,[checks([])],false);
    assert.equal(planResolution(facts(integrations,[...old,partial]),history(50)).failures.length,39);
    const verified=planResolution(facts(integrations,[...old,observed(50,[checks([])])]),history(50));
    assert.equal(verified.failures.length,0);assert.deepEqual(verified.recommended,[]);
});

test('attribution requires comparable symptom, a bounded interval and recorded impact; actionable failures stay visible',()=>{
    const e=facts([integration(12),{...integration(13),affected:missing}],[observed(11,[checks([])]),observed(12,[checks(['A'])]),observed(13,[checks(['A','B'])])]);
    const plan=planResolution(e,history(13));
    assert.equal(plan.failures.find(f=>f.failure.id==='A')?.actionability,'investigate');
    assert.equal(plan.failures.find(f=>f.failure.id==='B')?.actionability,'insufficient-evidence'); // #12's check demonstrated B was absent
    const missingImpact=planResolution({...e,integrations:e.integrations.map(i=>({...i,affected:missing}))},history(13));
    assert.ok(missingImpact.failures.every(f=>f.actionability==='insufficient-evidence'));
    assert.ok(!missingImpact.recommended.some(r=>r.action==='investigate'));
    assert.match(formatResolutionPlan('@test/project',plan),/Investigate \(1\)/);
});
