import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {filesystemSessionData} from '@laoban/session';
import {nativePathOperations,inspectLocalPath,readLocalDirectoryEntries,readLocalBinaryFile} from '@laoban/filesystem-local';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';

test('status reuses the planner and bulk ancestry, preserves recovery, and does not reread the status journal for new checks',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('red.zip');await f.bad('receive');
    const redPlan=await f.ok('plan');
    // A legacy direct failed receipt is still resolvable, but the plan must
    // retain the insufficient-attribution warning rather than claim cause.
    assert.match(redPlan,/lack enough evidence for attribution/);
    const redStatus=JSON.parse(await f.ok('status','--json'));
    const redDiagnostic=JSON.parse(await f.ok('plan','--json'));
    assert.deepEqual(redDiagnostic.resolutionQueue,redStatus.resolutionQueue);
    assert.equal(redDiagnostic.resolutionQueue[0][0].number,redStatus.actions.needsResolution[0].number);
    assert.match(redPlan,new RegExp('Next: laoban task resolve '+redDiagnostic.resolutionQueue[0][0].number));
    await f.make('green.zip',{change:{id:'green',attempt:1}},'source.txt','fixed\n');
    await f.ok('receive','--defer-check');
    const before=await f.ok('status');
    assert.match(before,/red.zip/);assert.match(before,/green.zip/);
    assert.match(before,/check required/);
    const check=await runCli(f.root,['check','--all','--build']);assert.equal(check.status,0,check.stderr);
    const sessions=join(f.root,'.laoban','sessions');
    const names=await readdir(sessions);
    const checkId=names.find(s=>s.endsWith('-check'));assert.ok(checkId);
    const result=JSON.parse(await readFile(join(sessions,checkId,'result.json'),'utf8'));
    assert.ok(Array.isArray(result.statusObservations));
    const receive=names.find(s=>s.endsWith('-patch-receive'));assert.ok(receive);
    const child=(await readdir(join(sessions,receive,'invocations'))).find(s=>s.endsWith('-check'));assert.ok(child);
    const childResult=JSON.parse(await readFile(join(sessions,receive,'invocations',child,'result.json'),'utf8'));
    assert.ok(Array.isArray(childResult.statusObservations));
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    let histories=0;
    const patchAccess={...adapter,revisionHistory:async(...args:Parameters<typeof adapter.revisionHistory>)=>{
        histories++;return adapter.revisionHistory(...args);
    },isAncestor:async()=>{throw Error('status must use the bulk graph');},
    history:async()=>{throw Error('status must not search Git per delivery');},
    commitInfo:async()=>{throw Error('status must not read each commit separately');}};
    const data=filesystemSessionData({paths:nativePathOperations,inspect:inspectLocalPath,list:readLocalDirectoryEntries,readBytes:readLocalBinaryFile});
    const evidenceReads:string[]=[];
    const sessionData={...data,
        history:async(root:string)=>{evidenceReads.push('history');return data.history(root);},
        activity:async(root:string,id:string,active:boolean)=>{evidenceReads.push('activity:'+id);return data.activity(root,id,active);},
        invocationMetadata:async(root:string,id:string,child:string)=>{evidenceReads.push('invocation:'+id+'/'+child);return data.invocationMetadata(root,id,child);},
        result:async(root:string,id:string,child?:string)=>{evidenceReads.push('result:'+id+(child?'/'+child:''));return data.result(root,id,child);}
    };
    const status=await runCli(f.root,['patch','status'],{patchAccess,sessionData,observationSource:()=>{throw Error('status must not scan historical observation journal');}});
    assert.equal(status.status,0,status.stderr+status.stdout);
    assert.equal(histories,1);
    for(const expected of ['history','activity:'+receive,'invocation:'+receive+'/'+child,'result:'+receive+'/'+child,'result:'+checkId])
        assert.ok(evidenceReads.includes(expected),expected+' not read via session data port');
    assert.match(status.stdout,/HEAD .* — PASSED/);
    assert.match(status.stdout,/Recently recovered[\s\S]*red.zip[\s\S]*green at #/);
    assert.match(status.stdout,/Recently verified[\s\S]*green.zip/);
    assert.doesNotMatch(status.stdout,/Needs resolution|check required|In progress/);
    assert.deepEqual(await readdir(sessions),names);
});
