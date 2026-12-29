import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import type {StatusRecord} from '@laoban/session';
import {compactPatchName} from '../../src/task-overview';
import {fixture,runCli} from '../../test-support/typed-fixture';
import {linkedStatus,reference,resolve} from '../../test-support/task-resolve-support';

const report=(session:string,module:string,failedFile?:string,invocationId?:string):StatusRecord=>({
    schemaVersion:1,session,instance:'report-'+module,invocation:'check',...(invocationId?{invocationId}:{}),script:'test',step:2,
    directory:'modules/'+module,finishedAt:'2026-12-27T10:00:00Z',succeeded:!failedFile,exitCode:null,
    errors:failedFile?['test case — '+failedFile+':12:4\nAssertion failed']:[],warnings:[],
    attribution:{module,project:'@test/project',component:null},
    reportSource:{instance:'producer-'+module,file:'test-results.json',module,project:'@test/project'}
});

async function recordReports(path:string,observations:readonly StatusRecord[]){
    const result=JSON.parse(await readFile(path,'utf8'));
    await writeFile(path,JSON.stringify({...result,statusObservations:observations}));
}

test('an integrated correction for #99 is not requested again; a failed full check verifies inventory but reports migration',async t=>{
    const f=await fixture(t,{fail:true});
    await f.make('restore-migrated-test-typecheck.zip');await f.bad('receive');
    const sessions=join(f.root,'.laoban','sessions');
    // Use the production patch number while retaining the fixture's real session ID.
    const received=(await readdir(sessions)).find(s=>s.endsWith('-patch-receive'))!;
    const receipt=join(sessions,received,'result.json');
    const originalResult=JSON.parse(await readFile(receipt,'utf8'));
    originalResult.completionMetadata.delivery.patchNumber=99;
    // Simulate a pre-registry receipt from an older installation.
    await rm(join(f.root,'.laoban','state','patch-ids.json'));
    await writeFile(receipt,JSON.stringify(originalResult));
    const original=(await linkedStatus(f)).items[0]!,ref=reference(original);
    assert.equal(ref.number,99);
    const invocation=(await readdir(join(sessions,ref.session,'invocations'))).find(s=>s.endsWith('-check'))!;
    assert.ok(invocation);
    const originalPath=join(sessions,ref.session,'invocations',invocation,'result.json');
    await recordReports(originalPath,[report(ref.session,'@laoban/node-execution','test/workspace-inventory.test.ts',invocation)]);
    await resolve(f,String(ref.number),async()=>{});
    await f.make('laoban-fast-workspace-inventory-tests.zip',{change:{id:'fast-workspace-inventory-tests',attempt:1},
        thread:{id:'speeding-up-test',title:'Speeding up test'},resolves:[ref]},'other.txt');
    await f.ok('receive','--defer-check');
    const before=await linkedStatus(f);
    const response=before.links.find(l=>l.target.number===ref.number)!;
    assert.ok(response.response.number);
    let copies=0;
    const pending=await resolve(f,String(ref.number),async()=>{copies++;});
    assert.equal(pending.status,0,pending.stderr);
    assert.match(pending.stdout,/already has integrated correction.*awaiting verification/);
    assert.equal(copies,0);
    assert.ok(before.actions.resolutionReceived.some(a=>a.resolves.includes(ref.number)));
    const failed=await runCli(f.root,['check','--all','--build']);
    assert.notEqual(failed.status,0);
    const checkId=(await readdir(sessions)).find(s=>s.endsWith('-check'))!;
    assert.ok(checkId);
    const path=join(sessions,checkId,'result.json');
    // The session itself failed, but its individual reports are authoritative.
    await recordReports(path,[report(checkId,'@laoban/node-execution'),report(checkId,'@laoban/command-migration','test/migration-status.test.mjs')]);
    const status=await f.ok('status');
    assert.match(status,/HEAD .* — FAILED/);
    assert.match(status,/Failed scope: test:2 @laoban\/command-migration test\/migration-status.test.mjs/);
    assert.doesNotMatch(status,/Failed scope:.*workspace-inventory/);
    assert.match(status,new RegExp('laoban admin log --failure --session '+checkId+' --clip'));
    assert.match(status,/Recently recovered[\s\S]*restore-migrated-test-typecheck.zip[\s\S]*resolved by #/);
    const plan=JSON.parse(await f.ok('plan','--json'));
    assert.equal(plan.plan.failures.length,1);
    assert.equal(plan.plan.failures[0].failure.module,'@laoban/command-migration');
    assert.equal(plan.plan.corrections[0].proof.session,checkId);
    assert.ok(plan.evidence.verification.some((v:{session:string;outcome:string})=>v.session===ref.session&&v.outcome==='failed'));
    const view=await linkedStatus(f);
    assert.equal(view.links.find(l=>l.target.number===ref.number)?.state,'verified');
    const unattributed=view.items.find(i=>i.session===checkId);
    assert.equal(unattributed?.filename,'laoban check');
    assert.equal(unattributed?.number,undefined);
    assert.ok(!view.actions.needsResolution.some(a=>a.session===checkId));
    assert.equal(view.recovered.find(r=>r.patch.number===ref.number)?.proof.session,checkId);
    const overview=await runCli(f.root,['task','status']);
    assert.equal(overview.status,0,overview.stderr);
    assert.ok(overview.stdout.includes(compactPatchName('#99 restore-migrated-test-typecheck.zip')));
    assert.match(overview.stdout,/Review.*resolved by #/);
    assert.match(overview.stdout,/Speeding up test.*scope verified for #99/);
    assert.match(overview.stdout,/Failed scope: test:2 @laoban\/command-migration/);
    assert.doesNotMatch(overview.stdout,/task resolve 99/);
    const beforeResolve=await readdir(sessions);
    const resolved=await resolve(f,String(ref.number),async()=>{copies++;});
    assert.equal(resolved.status,0,resolved.stderr);
    assert.match(resolved.stdout,new RegExp('affected failure verified by '+checkId));
    assert.equal(copies,0);
    assert.deepEqual(await readdir(sessions),beforeResolve);
});

test('no-change receipt uses the handover revision and scope without a new archive or check',async t=>{
    const f=await fixture(t,{fail:true});
    await f.make('red.zip');await f.bad('receive');
    const sessions=join(f.root,'.laoban','sessions');
    const received=(await readdir(sessions)).find(s=>s.endsWith('-patch-receive'))!;
    const invocation=(await readdir(join(sessions,received,'invocations'))).find(s=>s.endsWith('-check'))!;
    await recordReports(join(sessions,received,'invocations',invocation,'result.json'),[report(received,'@laoban/node-execution','test/inventory.test.ts',invocation)]);
    const ref=reference((await linkedStatus(f)).items[0]!);
    let clipboard='';
    const prepared=await resolve(f,String(ref.number),async text=>{clipboard=text;});
    assert.equal(prepared.status,0,prepared.stderr);
    const request=(await readdir(sessions)).find(s=>s.endsWith('-task-resolve'))!;
    assert.ok(clipboard.includes('laoban task no-change '+request));
    const sha=f.sha(),archives=(await readdir(f.root)).filter(x=>x.endsWith('.zip'));
    const result=await runCli(f.root,['task','no-change',request,'--reason','Reviewed the contribution; no defect found']);
    assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/verification unchanged/);
    assert.equal(f.sha(),sha);assert.deepEqual((await readdir(f.root)).filter(x=>x.endsWith('.zip')),archives);
    const plan=JSON.parse(await f.ok('plan','--json'));
    assert.equal(plan.plan.failures.length,1);
    const receipt=plan.evidence.investigations.find((x:{kind:string})=>x.kind==='no-change');
    assert.equal(receipt.requestSession,request);assert.equal(receipt.sourceRevision,sha);assert.ok(receipt.failureIds.length);
    const view=await linkedStatus(f);
    assert.ok(view.items.some(i=>i.number===ref.number&&i.state==='check failed'&&!i.resolution?.copied));
    assert.ok(view.actions.needsAttention.some(a=>a.number===ref.number&&a.status.includes('investigated, no change')));
    const beforeRepeat=await readdir(sessions);
    let repeatedCopies=0;
    const repeat=await resolve(f,undefined,async()=>{repeatedCopies++;});
    assert.equal(repeat.status,0,repeat.stderr);
    assert.match(repeat.stdout,/Investigation completed \(no change\).*Failure remains unresolved/);
    assert.equal(repeatedCopies,0);
    assert.deepEqual(await readdir(sessions),beforeRepeat);
    const duplicate=await runCli(f.root,['task','no-change',request,'--reason','again']);
    assert.notEqual(duplicate.status,0);assert.match(duplicate.stderr,/already recorded/);
});
