import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import type {Fixture,Inbox} from '../../test-support/typed-fixture';
import {selectTaskThread} from '../../src/threads/lifecycle';
import {parseThreads} from '../../src/threads/registry';
import type {ThreadView} from '../../src/threads/registry';

const task=(f:Fixture,...args:string[])=>runCli(f.root,['task',...args]);
const registry=async(f:Fixture)=>parseThreads(JSON.parse(await readFile(join(f.root,'.laoban','state','threads.json'),'utf8')));
const inbox=async(f:Fixture)=>JSON.parse(await f.ok('inbox','--json')) as Inbox;

test('task selector prefers an exact ID, matches titles literally and rejects ambiguity and unknown tasks',()=>{
    const first:ThreadView={id:'workers',title:'Remote Workers',state:'active'};
    const second:ThreadView={id:'other',title:'Remote Workers',state:'closed'};
    const third:ThreadView={id:'third',title:'workers',state:'active'};
    assert.equal(selectTaskThread([first,second,third],'workers'),first);
    assert.equal(selectTaskThread([first],'REMOTE WORKERS'),first);
    assert.equal(selectTaskThread([second],'other'),second);
    assert.throws(()=>selectTaskThread([first,second],'remote workers'),/Ambiguous.*workers.*other/);
    assert.throws(()=>selectTaskThread([first],'Remote.*'),/Unknown/);
});

test('task close and reopen share the existing transition, preserve evidence and gate incoming delivery',async t=>{
    const f=await deliveryFixture(runCli,t);
    const thread={id:'worker-task',title:'Remote Workers'};
    const delivered=await f.make('delivered.zip',{thread,change:{id:'first',attempt:1}});
    await f.ok('receive','--file',delivered);
    const received=await registry(f),head=f.sha(),tag=f.git('rev-parse','laoban/thread/worker-task');
    const sessions=join(f.root,'.laoban','sessions'),beforeSessions=await readdir(sessions);
    const checkFile=join(f.root,'.laoban','state','checks',head+'.json'),check=await readFile(checkFile,'utf8');
    // Lifecycle changes preserve the current effective check, just like the
    // existing thread command (the registry's cached check may have been pending).
    const effective={...received,threads:received.threads.map(row=>({...row,check:{revision:head,state:'passed' as const}}))};
    const next=await f.make('next.zip',{thread,change:{id:'next',attempt:1}},'other.txt','new content\n');
    let r=await task(f,'close','REMOTE WORKERS');assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/Thread worker-task: closed/);
    assert.deepEqual(await registry(f),{...effective,threads:effective.threads.map(row=>({...row,state:'closed'}))});
    assert.equal((await inbox(f)).deliveries.find(row=>row.path===next)?.state,'closed-thread');
    r=await task(f,'close','worker-task');assert.equal(r.status,0,r.stderr);
    assert.equal((await registry(f)).threads[0]?.state,'closed');
    assert.equal(f.sha(),head);assert.equal(f.git('rev-parse','laoban/thread/worker-task'),tag);
    assert.deepEqual(await readdir(sessions),beforeSessions);
    assert.equal(await readFile(checkFile,'utf8'),check);
    const refused=await f.bad('receive','--file',next);assert.match(refused.stdout+refused.stderr,/closed/i);assert.equal(f.sha(),head);
    const beforeReopenSessions=await readdir(sessions);
    // Existing ID-only command and the new task command operate on the same state.
    await f.ok('thread','reopen','worker-task');assert.equal((await registry(f)).threads[0]?.state,'active');
    await f.ok('thread','close','worker-task');
    r=await runCli(f.temp,['task','reopen','Remote Workers','--directory',f.root]);
    assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/Thread worker-task: active/);
    assert.deepEqual(await registry(f),effective);
    assert.equal((await inbox(f)).deliveries.find(row=>row.path===next)?.state,'new');
    r=await task(f,'reopen','worker-task');assert.equal(r.status,0,r.stderr);
    assert.deepEqual(await registry(f),effective);
    assert.equal(f.sha(),head);assert.equal(f.git('rev-parse','laoban/thread/worker-task'),tag);
    assert.deepEqual(await readdir(sessions),beforeReopenSessions);
    assert.equal(await readFile(checkFile,'utf8'),check);
    await f.ok('receive','--file',next);assert.notEqual(f.sha(),head);
});

test('unknown and ambiguous titles do not mutate the registry; closed tasks remain discoverable',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.ok('thread','start','one','--title','Same title');
    await f.ok('thread','start','two','--title','Same title');
    const path=join(f.root,'.laoban','state','threads.json'),before=await readFile(path,'utf8');
    for(const action of ['close','reopen']){
        const bad=await task(f,action,'Same title');assert.notEqual(bad.status,0);assert.match(bad.stderr,/Ambiguous.*one.*two/);
        const unknown=await task(f,action,'missing');assert.notEqual(unknown.status,0);assert.match(unknown.stderr,/Unknown development thread/);
        assert.equal(await readFile(path,'utf8'),before);
    }
    assert.equal((await task(f,'close','one')).status,0);
    const active=await f.ok('threads','--json'),all=await f.ok('threads','--json','--all');
    assert.doesNotMatch(active,/"id": "one"/);assert.match(all,/"id": "one"/);
    const taskStatus=await task(f,'status','--json'),allTasks=await task(f,'status','--json','--all');
    assert.equal(taskStatus.status,0,taskStatus.stderr);assert.equal(allTasks.status,0,allTasks.stderr);
    assert.doesNotMatch(taskStatus.stdout,/"id": "one"/);assert.match(allTasks.stdout,/"id": "one"/);
    assert.equal((await task(f,'reopen','one')).status,0);
    assert.deepEqual((await registry(f)).threads.map(row=>row.state),['active','active']);
});
