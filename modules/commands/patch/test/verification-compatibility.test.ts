import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeStatus} from '@laoban/session';
import {isErrors} from '@laoban/errors';
import type {StatusRecord} from '@laoban/session';
import {checkObservations,failureIdentity} from '../src/evidence/check-observations';
import {covers,observedFailures} from '../src/planner/failures';
import {recentRecoveries} from '../src/recent-recoveries';
import {latestVerificationByRevision} from '../src/planner/delivery-attention';
import type {VerificationFact} from '../src/evidence/contract';
import {fixture,runCli} from '../test-support/typed-fixture';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';

const one='v1:'+'a'.repeat(64),two='v1:'+'b'.repeat(64);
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
    const decoded=decodeStatus(base);
    assert.ok(!isErrors(decoded));assert.equal(decoded.value.checkDefinition,one);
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
    const facts={integrations:[],admissions:[],investigations:[],verification:[original,later]};
    const ancestor=async()=>true;
    assert.deepEqual(await recentRecoveries(history,evidence,[],revision,ancestor,5,facts),[]);
    assert.equal((await recentRecoveries(history,evidence,[],revision,ancestor,5,{...facts,verification:[original,{...later,checks:fact([pass()]).checks}]})).length,1);
});
