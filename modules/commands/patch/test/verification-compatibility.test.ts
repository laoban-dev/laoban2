import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeStatus} from '@laoban/session';
import {isErrors} from '@laoban/errors';
import type {StatusRecord} from '@laoban/session';
import {checkObservations,failureIdentity} from '../src/evidence/check-observations';
import {covers,observedFailures,assessVerification,absenceProof,diagnosisFor,withDiagnosticBounds,failuresFor,recoveryProofs} from '../src/planner/failures';
import {revisionAncestry} from '../src/planner/history';
import {recentRecoveries,recoveryStatus} from '../src/recent-recoveries';
import {latestVerificationByRevision} from '../src/planner/delivery-attention';
import type {VerificationFact} from '../src/evidence/contract';
import {fixture,runCli} from '../test-support/typed-fixture';
import {mkdir,readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';

const one='v2:'+'a'.repeat(64),two='v2:'+'b'.repeat(64);
const legacyOne='v1:'+'a'.repeat(64),legacyTwo='v1:'+'b'.repeat(64);
const base:StatusRecord={schemaVersion:1,session:'2026-check',instance:'r1',invocation:'check',script:'test',step:2,directory:'modules/a',
    finishedAt:'2026-12-27T00:00:00Z',succeeded:false,exitCode:null,errors:['case — test/a.test.ts:12:4'],warnings:[],
    attribution:{project:'@test/project',module:'a',component:null},reportSource:{instance:'producer',file:'test-results.json',module:'a',project:'@test/project'},
    checkDefinition:one};
const pass=(patch:Partial<StatusRecord>={}):StatusRecord=>({...base,succeeded:true,errors:[],...patch});
const fact=(rows:StatusRecord[],wholeProject=true,outcome:VerificationFact['outcome']='passed'):VerificationFact=>({
    session:base.session,revision:'a'.repeat(40),completed:base.finishedAt,outcome,wholeProject,checks:checkObservations(rows,base.session,'@test/project')
});
test('known failures require the same definition and module even when a whole-project check passes',()=>{
    const f=failureIdentity(base,base.errors[0]!,0);
    assert.equal(covers(fact([pass()]),f),true);
    assert.equal(covers(fact([pass()],false),f),true);
    assert.equal(covers(fact([pass({checkDefinition:two})]),f),false);
    assert.equal(covers(fact([]),f),false);
    assert.equal(covers(fact([pass({attribution:{...base.attribution!,module:'b'}})]),f),false);
    const {checkDefinition:_,...legacy}=base;
    assert.equal(covers(fact([pass()]),failureIdentity(legacy,base.errors[0]!,0)),true);
    assert.equal(covers(fact([pass()],false),failureIdentity(legacy,base.errors[0]!,0)),false);
});
test('separate report definitions cannot overwrite one another; stable file identity includes definition',()=>{
    const result=fact([base,pass({instance:'r2',checkDefinition:two})],true,'failed');
    assert.equal(result.checks.kind,'known');
    if(result.checks.kind==='known')assert.equal(result.checks.value.length,2);
    const [failure]=observedFailures(result);
    assert.ok(failure);
    assert.equal(covers(result,failure.failure),false);
    assert.notEqual(failureIdentity({...base,checkDefinition:two},base.errors[0]!,0).id,failure.failure.id);
    assert.equal(failureIdentity(base,'case — test/a.test.ts:45:5',0).id,failure.failure.id);
});
test('execution acquisition errors are unknown evidence, not product symptoms',()=>{
    const {reportSource:_,...producer}=base;
    const result=fact([{...producer,errors:['EBUSY']}],false,'failed');
    assert.equal(result.checks.kind,'known');
    if(result.checks.kind==='known')assert.equal(result.checks.value[0]?.outcome,'unknown');
    assert.equal(observedFailures(result)[0]?.failure.stable,false);
});
test('status decoding preserves known fingerprints, accepts legacy observations and rejects invalid digests',()=>{
    const decoded=decodeStatus({...base,command:'pnpm --filter a test'});
    assert.ok(!isErrors(decoded));assert.equal(decoded.value.checkDefinition,one);assert.equal(decoded.value.command,'pnpm --filter a test');
    assert.ok(!isErrors(decodeStatus({...base,checkDefinition:legacyOne})));
    assert.ok(isErrors(decodeStatus({...base,command:42})));
    assert.ok(isErrors(decodeStatus({...base,checkDefinition:'v3:'+'a'.repeat(64)})));
    const {checkDefinition:_,...legacy}=base;
    assert.ok(!isErrors(decodeStatus(legacy)));
    assert.ok(isErrors(decodeStatus({...base,checkDefinition:'not a digest'})));
    const child={...base,invocation:'patch receive',invocationId:'001-check'};
    assert.equal(fact([child]).checks.kind,'known');
    assert.equal(fact([{...child,invocationId:'001-test'}]).checks.kind,'missing');
});
test('later scoped pass retains a definitive whole-project result at the same revision',()=>{
    const whole=fact([base],true,'failed'),partial={...fact([pass()],false),completed:'2026-12-27T00:01:00Z'};
    assert.equal(latestVerificationByRevision([partial,whole]).get(whole.revision),whole);
});
test('native checks persist fingerprints and the planner reads clean scoped success',async t=>{
    const f=await fixture(t);
    const config=(command:string)=>JSON.stringify({name:'@test/project',scripts:{check:{description:'Verify',script:[{command,status:true}]}}});
    await f.put('.laoban/laoban.yaml',config('file:mkDir(checked)'));
    f.git('add','.');f.git('commit','-qm','check definition');
    const check=async()=>{
        const result=await runCli(f.root,['check','--build','--module','a']);
        assert.equal(result.status,0,result.stderr+result.stdout);
        const dirs=await readdir(join(f.root,'.laoban','sessions'));
        const raw:unknown=JSON.parse(await readFile(join(f.root,'.laoban','sessions',dirs.sort().at(-1)!,'result.json'),'utf8'));
        assert.ok(raw&&typeof raw==='object'&&'statusObservations' in raw&&Array.isArray(raw.statusObservations));
        const decoded=decodeStatus(raw.statusObservations[0]);assert.ok(!isErrors(decoded));
        assert.match(decoded.value.checkDefinition??'',/^v1:[a-f0-9]{64}$/);
        assert.match(decoded.value.command??'',/mkDir/);
        return decoded.value.checkDefinition;
    };
    const first=await check();assert.equal(await check(),first);
    assert.match(await f.ok('plan'),/HEAD .* — PARTIAL/);
    await f.put('.laoban/laoban.yaml',config('file:mkDir(other)'));
    f.git('add','.');f.git('commit','-qm','change definition');
    assert.notEqual(await check(),first);
});

test('recent recovery provenance cannot claim green using an incompatible definition',async()=>{
    const original=fact([base],true,'failed'),revision='b'.repeat(40);
    const later={...fact([pass({checkDefinition:two})]),revision,session:'later',completed:'2026-12-27T00:01:00Z'};
    const history=[{key:'review/change',number:1,session:original.session,filename:'failed.zip',revision:original.revision,state:'check failed',started:null,completed:null}];
    const evidence=[{revision,state:'passed' as const,session:later.session},{revision:original.revision,state:'failed' as const,session:original.session}];
    const ancestry=revisionAncestry({head:revision,complete:true,revisions:[{revision:original.revision,parents:[]},{revision,parents:[original.revision]}]});
    const assessment=assessVerification([original,later],ancestry);
    assert.equal(assessment.outstanding.length,1);
    assert.equal(assessment.recovered.length,0);
    const ancestor=async()=>true;
    assert.deepEqual(await recentRecoveries(history,evidence,[],revision,ancestor,5,assessment),[]);
    const recovered=assessVerification([original,{...later,checks:fact([pass()]).checks}],ancestry);
    assert.equal(recovered.outstanding.length,0);
    assert.deepEqual(recovered.recovered.map(r=>r.proofs.map(p=>p.session)),[[later.session]]);
    assert.equal((await recentRecoveries(history,evidence,[],revision,ancestor,5,recovered)).length,1);
});

test('legacy module reports can prove recovery across differently rendered commands, but not across scopes or absent reports',()=>{
    const original={...base,checkDefinition:legacyOne};
    const failure=failureIdentity(original,original.errors[0]!,0);
    assert.ok(failure.id.includes(legacyOne)); // preserve historical receipt references
    const successful=pass({checkDefinition:legacyTwo,command:'pnpm --filter a test'});
    assert.equal(covers(fact([successful],false),failure),true);
    assert.equal(covers(fact([{...successful,checkDefinition:one}],false),failure),true);
    assert.equal(covers(fact([{...successful,script:'compile'}],false),failure),false);
    assert.equal(covers(fact([{...successful,step:1}],false),failure),false);
    assert.equal(covers(fact([{...successful,directory:'modules/b'}],false),failure),false);
    assert.equal(covers(fact([{...successful,reportSource:{...base.reportSource!,file:'other.json'}}],false),failure),false);
    const {reportSource:_,...producer}=successful;
    assert.equal(covers(fact([producer],false),failure),false);
    const failed={...successful,succeeded:false,errors:['another case — test/b.test.ts:1:1']};
    assert.equal(covers(fact([failed],false,'failed'),failure),false);
    assert.equal(covers(fact([successful,failed],false,'failed'),failure),false);
});

test('native module reports retain the real producer command but compare independently of the selected execution',async t=>{
    const f=await fixture(t);
    await mkdir(join(f.root,'modules','b'));
    await f.put('modules/b/module.laoban.yaml',JSON.stringify({name:'b'}));
    await f.put('.gitignore','*.zip\n.laoban/config.yaml\n.laoban/sessions/\n.laoban/cache/\n.laoban/status/\n.laoban/profile/\n**/result.json\n');
    await f.put('producer.cjs','for(const name of process.argv.slice(2))require("node:fs").writeFileSync("modules/"+name+"/result.json",JSON.stringify({success:true,errors:[]}));');
    const configure=async(command:string)=>{
        await f.put('.laoban/laoban.yaml',JSON.stringify({name:'@test/project',scripts:{check:{description:'Verify',script:'script:test'},test:{description:'Test',script:{command:'global:node producer.cjs '+command,result:{scope:'modules',file:'result.json',extractor:'jq',extract:'{status: .success, errors: .errors}'}}}}}));
        f.git('add','.');f.git('commit','-qm','execution selection '+command);
    };
    const check=async(args:string[])=>{
        const result=await runCli(f.root,['check','--build',...args]);
        assert.equal(result.status,0,result.stderr+result.stdout);
        const dirs=await readdir(join(f.root,'.laoban','sessions'));
        const raw:unknown=JSON.parse(await readFile(join(f.root,'.laoban','sessions',dirs.sort().at(-1)!,'result.json'),'utf8'));
        assert.ok(raw&&typeof raw==='object'&&'statusObservations' in raw&&Array.isArray(raw.statusObservations));
        const records=raw.statusObservations.map(decodeStatus);
        assert.ok(records.every(r=>!isErrors(r)));
        const observed=records.flatMap(r=>isErrors(r)?[]:[r.value]);
        const a=observed.find(r=>r.reportSource&&r.attribution?.module==='a');
        assert.ok(a);assert.match(a.checkDefinition??'',/^v2:[a-f0-9]{64}$/);
        return a;
    };
    await configure('a b');
    const whole=await check(['--all']);
    await configure('a');
    const selected=await check(['--module','^a$']);
    assert.equal(whole.checkDefinition,selected.checkDefinition);
    assert.equal(whole.command,'node producer.cjs a b');
    assert.equal(selected.command,'node producer.cjs a');
});

test('retained evidence distinguishes diagnostic bounds, exact absence and revision status',()=>{
    const before={...fact([pass()],false),session:'before',revision:'before'};
    const original={...fact([base],true,'failed'),session:'original',revision:'original'};
    const changed={...fact([pass({checkDefinition:two})]),session:'changed',revision:'changed'};
    const pending={...changed,session:'pending',completed:null,outcome:'pending' as const};
    const ancestry=revisionAncestry({head:changed.revision,complete:true,revisions:[
        {revision:before.revision,parents:[]},{revision:original.revision,parents:[before.revision]},{revision:changed.revision,parents:[original.revision]}]});
    const assessment=assessVerification([pending,changed,original,before],ancestry);
    const [f]=assessment.outstanding;assert.ok(f);
    assert.deepEqual(failuresFor(assessment)({...original}),[f]);
    const absent=absenceProof(assessment);
    assert.equal(absent({...before},{...f.failure}),true);
    assert.equal(absent(changed,f.failure),false);
    assert.equal(absent(pending,f.failure),false);
    assert.deepEqual(diagnosisFor(withDiagnosticBounds(assessment,[f],ancestry))({...f,observation:{...original}}),{wholeGreenAfter:true,priorPasses:[before]});
    assert.equal(assessment.latest.get(changed.revision),changed);
    assert.ok(assessment.passedRevisions.has(original.revision));
    assert.deepEqual(recoveryProofs(assessment,original.session,original.revision),[]);
    assert.deepEqual(assessment,assessVerification([before,original,changed,pending],ancestry));
});

test('same symptom ID in different report scopes retains different proof',()=>{
    const original={...fact([base,{...base,instance:'r2',reportSource:{...base.reportSource!,file:'other.json'}}],true,'failed'),session:'original',revision:'original'};
    const later={...fact([pass()],false),session:'later',revision:'later'};
    const ancestry=revisionAncestry({head:later.revision,complete:true,revisions:[{revision:original.revision,parents:[]},{revision:later.revision,parents:[original.revision]}]});
    const assessment=assessVerification([original,later],ancestry);
    assert.equal(assessment.outstanding.length,1);
    assert.equal(assessment.recovered.length,1);
    const open=assessment.outstanding[0]!,closed=assessment.recovered[0]!;
    assert.equal(open.failure.id,closed.occurrence.failure.id);
    assert.equal(absenceProof(assessment)(later,open.failure),false);
    assert.equal(absenceProof(assessment)(later,closed.occurrence.failure),true);
    assert.deepEqual(recoveryProofs(assessment,original.session,original.revision),[]);
});

test('recovery history consumes retained scope proof even when the proving check failed elsewhere',async()=>{
    const original={...fact([base],true,'failed'),session:'original',revision:'original'};
    const independent={...base,instance:'other',directory:'modules/b',attribution:{...base.attribution!,module:'b'},
        reportSource:{...base.reportSource!,module:'b'},errors:['case — test/b.test.ts:12:4']};
    const proof={...fact([pass(),independent],true,'failed'),session:'proof',revision:'proof'};
    const ancestry=revisionAncestry({head:proof.revision,complete:true,revisions:[{revision:original.revision,parents:[]},{revision:proof.revision,parents:[original.revision]}]});
    const assessment=assessVerification([original,proof],ancestry);
    assert.equal(assessment.outstanding.length,1);
    assert.equal(assessment.outstanding[0]?.failure.module,'b');
    assert.deepEqual(recoveryProofs(assessment,original.session,original.revision),[proof]);
    const history=[{key:'review/change',number:1,session:original.session,filename:'failed.zip',revision:original.revision,state:'check failed',started:null,completed:null}];
    const rows=await recentRecoveries(history,[{revision:original.revision,state:'failed',session:original.session}],[],proof.revision,
        async()=>{throw Error('Retained proof must not reacquire ancestry');},5,assessment);
    assert.equal(rows.length,1);
    assert.equal(rows[0]?.kind,'scope');
    assert.equal(rows[0]?.proof.session,proof.session);
    assert.match(recoveryStatus(rows[0]!),/scope recovered at/);
});

test('diagnostic work is bounded by origins rather than the count of inherited failures',()=>{
    const rows=Array.from({length:150},(_,i)=>({
        ...fact([i<100?pass():base],true,i<100?'passed':'failed'),
        session:String(i).padStart(3,'0'),revision:String(i)
    }));
    const ancestry=revisionAncestry({head:'149',complete:true,revisions:rows.map((v,i)=>({revision:v.revision,parents:i?[String(i-1)]:[]}))});
    let comparisons=0;
    const counted={...ancestry,contains:(a:string,b:string)=>{comparisons++;return ancestry.contains(a,b);}};
    const assessed=assessVerification(rows,counted);
    assert.equal(assessed.diagnoses.size,0);
    assert.equal(assessed.outstanding.length,50);
    const bounded=withDiagnosticBounds(assessed,[assessed.outstanding[0]!],counted);
    assert.equal(bounded.diagnoses.size,1);
    assert.deepEqual(diagnosisFor(bounded)(assessed.outstanding[0]!).priorPasses.map(p=>p.revision),['99']);
    assert.ok(comparisons<25000,'Unexpected repeated diagnostic comparisons: '+comparisons);
});
