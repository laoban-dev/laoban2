import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {rm} from 'node:fs/promises';
import {runCli} from '../test-support/cli-fixture.mjs';
import {deliveryFixture} from '../test-support/delivery-fixture.mjs';
const {verificationEvidence,unresolvedVerification}=createRequire(import.meta.url)('../src/attention');
const state=(f)=>f.ok('status','--json').then(JSON.parse);
const threads=(f)=>f.ok('threads','--json').then(JSON.parse);
const statusRow=(output,filename)=>output.split('\n').find(line=>line.startsWith(filename+' '));
test('attention lists incoming thread and ready patch; completed delivery leaves only the historical record',async t=>{
    const f=await deliveryFixture(runCli,t);
    const zip=await f.make('ready.zip');
    let s=await state(f);
    assert.equal(s.check,'unverified');assert.deepEqual(s.items.map(i=>[i.filename,i.thread,i.state]),[['ready.zip','review','ready']]);
    assert.equal((await threads(f))[0].state,'incoming');
    const table=await f.ok('status');
    assert.match(table,/^PATCH FILE\s+#\s+TASK\s+CHANGE\s+STATUS\s+NEXT ACTION$/m);
    assert.match(statusRow(table,'ready.zip'),/^ready\.zip\s+—\s+Review\s+fix: verified change\s+ready\s+patch receive$/);
    assert.match(await f.ok('thread','review'),/No integrated deliveries yet/);
    await f.ok('receive','--file',zip);
    s=await state(f);assert.equal(s.check,'passed');assert.deepEqual(s.items,[]);
    assert.equal((await threads(f))[0].summary,'no outstanding deliveries');
    assert.equal(JSON.parse(await f.ok('status','--all','--json')).rows.length,1);
    assert.equal(f.git('status','--porcelain'),'');
});
test('rebase survives deletion of download and disappears when a higher attempt is integrated',async t=>{
    const f=await deliveryFixture(runCli,t);
    const zip=await f.make('conflict.zip');
    await f.put('source.txt','intervening\n');f.git('add','.');f.git('commit','-qm','intervening');
    await f.bad('receive','--file',zip);
    let s=await state(f);assert.equal(s.items.length,1);assert.equal(s.items[0].state,'rebase required');
    assert.match(s.items[0].archive,/\.zip$/);assert.match(s.items[0].session,/-patch-receive$/);
    assert.ok(s.items[0].reason);
    assert.ok(statusRow(await f.ok('status'),'conflict.zip').endsWith('task resolve '+s.items[0].number));
    assert.ok((await f.ok('status','--full')).includes(s.items[0].reason));
    await rm(zip);
    s=await state(f);assert.equal(s.items[0].filename,'conflict.zip');assert.match((await threads(f))[0].summary,/rebase required/);
    const next=await f.make('rebased.zip',{change:{id:'first',attempt:2}});
    s=await state(f);assert.deepEqual(s.items.map(i=>i.filename),['rebased.zip']);
    await f.ok('receive','--file',next);await rm(next);
    assert.deepEqual((await state(f)).items,[]);
});
test('failed project check retains archive and is cleared by a full successful descendant check, not by partial check',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('red.zip');await f.bad('receive');
    let s=await state(f);assert.equal(s.check,'failed');assert.equal(s.items.length,1);assert.equal(s.items[0].filename,'red.zip');
    assert.match(s.items[0].archive,/\.zip$/);
    await f.put('source.txt','fixed\n');f.git('add','.');f.git('commit','-qm','fix forward');
    const partial=await runCli(f.root,['check','--module','a']);assert.equal(partial.status,0,partial.stderr);
    s=await state(f);assert.equal(s.check,'unverified');assert.equal(s.items.length,1);
    const full=await runCli(f.root,['check','--all']);assert.equal(full.status,0,full.stderr);
    s=await state(f);assert.equal(s.check,'passed');assert.deepEqual(s.items,[]);
    assert.equal((await threads(f))[0].summary,'no outstanding deliveries');
    assert.match(await f.ok('status','--all'),/red.zip/);
});
test('proof projection respects ancestry, newer definitive failures and inconclusive checks',async()=>{
    const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40),d='d'.repeat(40);
    const graph=new Set([a+b,a+c,b+c,d+c]);
    const ancestor=async(x,y)=>graph.has(x+y);
    const ev=(revision,state,session)=>({revision,state,session});
    let r=await unresolvedVerification([ev(b,'passed','2'),ev(a,'failed','1'),ev(d,'failed','0')],c,ancestor);
    assert.deepEqual(r.rows.map(x=>x.revision),[d]);assert.equal(r.current,'unverified');
    r=await unresolvedVerification([ev(b,'inconclusive','3'),ev(b,'failed','2'),ev(b,'passed','1')],b,ancestor);
    assert.equal(r.current,'failed');assert.equal(r.rows.length,1);
    r=await unresolvedVerification([ev(b,'passed','2'),ev(a,'failed','1')],b,ancestor);
    assert.equal(r.current,'passed');assert.deepEqual(r.rows,[]);
});
test('ordinary dirty, moving and filtered checks are not whole-project revision proof',()=>{
    const a='a'.repeat(40),b='b'.repeat(40);
    const git=(sha,dirty=false)=>({kind:'repository',commitSha:sha,commitMessage:'test',dirty,changedFiles:dirty?['file']:[]});
    const session=(id,selection,start,end)=>({session:id,started:null,completed:'2026-12-25T00:00:00Z',succeeded:true,
        invocation:{metadata:{command:'check',selection,git:start}},completionMetadata:{git:end}});
    assert.equal(verificationEvidence([
        session('dirty',{all:true},git(a,true),git(a)),
        session('moved',{all:true},git(a),git(b)),
        session('filtered',{all:true,module:'a'},git(a),git(a)),
        session('make',{},git(a),git(a)),
        session('clean',{all:true},git(a),git(a))
    ]).map(x=>x.session).join(','),'clean');
});
test('help focuses on everyday commands while old recovery commands remain usable',async t=>{
    const f=await deliveryFixture(runCli,t);
    const result=await f.run('--help');assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/status \[options\]/);assert.match(result.stdout,/threads \[options\]/);
    assert.doesNotMatch(result.stdout,/^  (inbox|verify|commit|discard) \[options\]/m);
    assert.match(await f.ok('inbox'),/No actionable/);
    await f.ok('thread','start','planned','--title','Planned');
    assert.match(await f.ok('thread','planned'),/No integrated deliveries yet/);
    await f.ok('thread','close','planned');
    assert.deepEqual(await threads(f),[]);assert.equal(JSON.parse(await f.ok('threads','--all','--json'))[0].state,'closed');
});

test('a committed supersession resolves a rebase even when the old download is removed',async t=>{
    const f=await deliveryFixture(runCli,t);
    const old=await f.make('old.zip');
    await f.put('source.txt','intervening\n');f.git('add','.');f.git('commit','-qm','intervening');
    await f.bad('receive','--file',old);await rm(old);
    const replacement=await f.make('replacement.zip',{change:{id:'replacement',attempt:1},supersedes:['review/first']});
    // Downloading a distinct replacement is not yet a durable supersession.
    assert.deepEqual((await state(f)).items.map(i=>i.state).sort(),['ready','rebase required']);
    await f.ok('receive','--file',replacement);await rm(replacement);
    assert.deepEqual((await state(f)).items,[]);
});
test('retained thread verification remains visible after session cleanup and is not a second history store',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('red.zip');await f.bad('receive');
    await rm(f.root+'/.laoban/sessions',{recursive:true,force:true});
    const s=await state(f);assert.equal(s.check,'failed');assert.equal(s.items[0].state,'check failed');
    assert.equal(s.items[0].filename,'red.zip');assert.equal(s.items[0].session,undefined);
});

test('worker revision evidence remains definitive after the developer HEAD moves',()=>{
    const a='a'.repeat(40),b='b'.repeat(40);
    const git={kind:'repository',commitSha:b,commitMessage:'newer',dirty:false,changedFiles:[]};
    const session=(id,delivery)=>({session:id,started:null,completed:'2026-12-26T00:00:00Z',succeeded:delivery.check,
        invocation:{metadata:{command:'patch',git}},completionMetadata:{git,delivery}});
    const records=verificationEvidence([
        session('verified',{revision:a,check:true,headMoved:false,workerDispatch:true,workerRevision:a}),
        session('lost',{revision:a,check:false,headMoved:true,workerDispatch:true})
    ]);
    assert.deepEqual(records.map(r=>[r.session,r.state]).sort(),[['lost','inconclusive'],['verified','passed']]);
});

test('status table identifies each dirty-tree blocker without changing Git or duplicating the diagnostic',async t=>{
    const f=await deliveryFixture(runCli,t),head=f.sha();
    await f.make('one.zip');
    await f.make('two.zip',{change:{id:'second',attempt:1}},'other.txt');
    const reason='Working tree or index is not clean';
    const assertBlocked=async()=>{
        const before=f.git('status','--porcelain');
        const output=await f.ok('status');
        assert.match(output,/^HEAD .* INCONCLUSIVE \(working tree dirty\)$/m);
        for(const name of ['one.zip','two.zip']){
            assert.match(statusRow(output,name),/\s+blocked\s+Working tree or index is not clean$/);
        }
        assert.equal(output.split(reason).length-1,2);
        const json=await state(f);
        assert.equal(json.dirty,true);
        assert.equal(json.items.length,2);
        assert.ok(json.items.every(i=>i.state==='blocked'&&i.reason===reason));
        assert.equal(f.sha(),head);
        assert.equal(f.git('status','--porcelain'),before);
    };
    await f.put('source.txt','unstaged change\n');
    await assertBlocked();
    f.git('add','source.txt');
    await assertBlocked();
    f.git('restore','--staged','--worktree','source.txt');
    await f.put('untracked.txt','untracked change\n');
    await assertBlocked();
    await rm(f.root+'/untracked.txt');
    const clean=await f.ok('status');
    for(const name of ['one.zip','two.zip'])assert.match(statusRow(clean,name),/\s+ready\s+patch receive$/);
    assert.doesNotMatch(clean,/Working tree or index is not clean/);
    assert.equal(f.git('status','--porcelain'),'');
});

test('status table distinguishes an interrupted receipt from a dirty working tree',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.make('waiting.zip');
    const incoming=await f.make('interrupted.zip',{change:{id:'second',attempt:1}},'other.txt');
    const {nativeDeliveryAccess,gitProjectRoot}=createRequire(import.meta.url)('@laoban/node-git');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    const before=f.sha();
    const interrupted=await runCli(f.root,['patch','receive','--file',incoming],{patchAccess:{...adapter,commit:async()=>{throw Error('interrupted');}}});
    assert.notEqual(interrupted.status,0);
    const reason='An interrupted delivery is pending; use patch receive to recover';
    const table=await f.ok('status');
    assert.match(statusRow(table,'interrupted.zip'),/interrupted — receive to recover/);
    assert.ok(statusRow(table,'waiting.zip').endsWith(reason));
    assert.equal(table.split(reason).length-1,1);
    const json=await state(f);
    assert.equal(json.items.find(i=>i.filename==='waiting.zip').reason,reason);
    assert.equal(f.sha(),before);
});
