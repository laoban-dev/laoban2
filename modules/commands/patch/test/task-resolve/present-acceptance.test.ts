import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unlink} from 'node:fs/promises';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {linkedStatus,resolve,taskStatus} from '../../test-support/task-resolve-support';
import {attentionOutcomes,resolutionAction} from '../../src/attention-outcomes';
import {decideResolution} from '../../src/attention-selection';
import type {AttentionItem} from '../../src';

const noClipboard=async()=>assert.fail('guidance must not prepare a clipboard handover');

test('present rebase response can be accepted by number without integrating or checking',async t=>{
    const f=await deliveryFixture(runCli,t);
    const first=await f.make('first.zip');
    await f.put('source.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');
    const original=(await linkedStatus(f)).items[0]!;
    const response=await f.make('attempt-2.zip',{change:{id:'first',attempt:2}});
    await f.put('source.txt','changed\n');await f.put('other.txt','also changed\n');
    f.git('add','.');f.git('commit','-qm','manual work with other changes');
    const head=f.sha();
    const receive=await f.run('receive');
    assert.equal(receive.status,0,receive.stderr);
    assert.match(receive.stdout,/PRESENT\s+attempt-2.zip/);
    assert.match(receive.stdout,/Next: laoban task resolve/);
    const view=await linkedStatus(f);
    assert.equal(view.actions.needsAttention[0]?.number,original.number);
    assert.equal(view.actions.needsAttention[0]?.nextAction,'task ignore '+original.number);
    const guidance=await resolve(f,undefined,noClipboard);
    assert.equal(guidance.status,0,guidance.stderr);
    assert.match(guidance.stdout,new RegExp('Next: laoban task ignore '+original.number));
    assert.match(guidance.stdout,/attempt-2.zip/);
    assert.match((await runCli(f.root,['task','status'])).stdout,new RegExp('task ignore '+original.number));
    const ignored=await runCli(f.root,['task','ignore',String(original.number)],{copyToClipboard:noClipboard});
    assert.equal(ignored.status,0,ignored.stderr);
    assert.equal(f.sha(),head);assert.equal(f.git('status','--porcelain'),'');
    const after=await linkedStatus(f);
    assert.equal(after.actions.needsAttention.length,0);
    assert.equal(after.actions.ignored[0]?.status,'present');
    assert.equal(after.actions.ignored[0]?.number,original.number);
    assert.match(await f.ok('receive'),/No new deliveries\./);
    assert.doesNotMatch(await f.ok('receive'),/PRESENT/);
    const history=(await taskStatus(f,'review'))[0]!.history;
    assert.equal(history[0]?.state,'ignored — present');
    assert.equal(history[0]?.number,original.number);
    assert.match(history[0]!.session,/-task-ignore$/);
    assert.equal(history[1]?.state,'rebase required');
    // The acceptance survives removal of both ZIPs; the earlier rebase stays historical.
    await unlink(first);await unlink(response);
    assert.equal((await linkedStatus(f)).actions.needsResolution.length,0);
    assert.equal((await linkedStatus(f)).actions.ignored.length,1);
    // A newer attempt is not silently ignored.
    await f.make('attempt-3.zip',{change:{id:'first',attempt:3}},'source.txt','new version\n');
    const later=await linkedStatus(f);
    assert.equal(later.actions.incoming[0]?.number,original.number);
    assert.equal(later.actions.ignored.length,0);
});

test('unnumbered present delivery is explicitly selectable by manifest attempt',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.make('present.zip');
    await f.put('source.txt','changed\n');await f.put('other.txt','also changed\n');
    f.git('add','.');f.git('commit','-qm','manual work');
    const head=f.sha(),status=await linkedStatus(f);
    assert.equal(status.actions.needsAttention[0]?.nextAction,'task ignore review/first@1');
    const guidance=await resolve(f,undefined,noClipboard);
    assert.equal(guidance.status,0,guidance.stderr);
    assert.match(guidance.stdout,/task ignore review\/first@1/);
    const ignored=await runCli(f.root,['task','ignore','review/first@1']);
    assert.equal(ignored.status,0,ignored.stderr);
    const after=await linkedStatus(f);
    assert.ok(after.actions.ignored[0]?.number);
    assert.equal(f.sha(),head);
    assert.equal(JSON.parse(await f.ok('status','--json')).check,'unverified');
    assert.doesNotMatch(await f.ok('receive'),/PRESENT/);
});

test('resolve consumes the same operational action as status for non-handover states',()=>{
    const cases:AttentionItem[]=[
        {filename:'laoban check',state:'check failed',inspectSession:'check-1'},
        {filename:'pending.zip',state:'check required',number:2},
        {filename:'new.zip',state:'ready'},
        {filename:'running.zip',state:'check running'},
        {filename:'interrupted.zip',state:'interrupted — receive to recover'},
    ];
    for(const item of cases){
        const view={history:[],items:[item]},decision=decideResolution(view);
        const action=resolutionAction(view,decision);
        assert.equal(action.kind,'guide');
        if(action.kind==='guide')assert.deepEqual(action.outcome.action,Object.values(attentionOutcomes(view.items,[],[],decision)).flat()[0]?.action);
    }
});

test('a present attempt sharing a number with an independent failure uses exact attempt selection',()=>{
    const manifest={version:1 as const,project:'@test/project',baseRevision:null,baseSnapshot:'base.zip',thread:{id:'review',title:'Review'},change:{id:'first',attempt:2}};
    const present:AttentionItem={state:'present',filename:'attempt-2.zip',manifest,number:236};
    const failure:AttentionItem={state:'check failed',filename:'older.zip',session:'check',key:'review/first',number:236};
    const view={items:[present,failure],history:[]},decision=decideResolution(view);
    const outcome=attentionOutcomes(view.items,[],[],decision).needsAttention.find(o=>o.item===present);
    assert.deepEqual(outcome?.action,{kind:'ignore-present',selector:'review/first@2'});
});
