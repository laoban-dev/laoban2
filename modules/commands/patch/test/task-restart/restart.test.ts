import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,access} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeArchive} from '@laoban/zip-io';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import type {Fixture} from '../../test-support/typed-fixture';
import {archives,run,put,threadList,nativeCommandServices} from '../../test-support/task-start-support';

const restart=(f:Fixture,...args:string[])=>runCli(f.root,['task','restart',...args]);
const identity={version:1,project:'@test/project',thread:{id:'workers',title:'Workers'}};
async function archiveContents(output:string){
    const path=output.match(/^Restart ZIP: (.+)$/m)?.[1]?.trim();assert.ok(path,output);
    const members=decodeArchive(await readFile(path));
    return {path,get:(name:string)=>{const member=members.find(m=>m.path===name);assert.ok(member,name);return new TextDecoder().decode(member.bytes);}};
}
async function handoverSessions(f:Fixture){
    const directory=join(f.root,'.laoban','sessions');
    const ids=(await readdir(directory)).filter(id=>/-task-(start|restart)$/.test(id)).sort();
    return Promise.all(ids.map(async id=>({id,result:JSON.parse(await readFile(join(directory,id,'result.json'),'utf8')) as {
        succeeded:boolean;completionMetadata:{taskHandover:{project:string;thread:{id:string;title:string};action:string;archive?:string}}
    }})));
}

test('restart uses the same thread with current source, recent history and only its outstanding work; no Git mutation',async t=>{
    const f=await deliveryFixture(runCli,t);await put(f,{prompt:'Project ${project}: ${task} (${taskId})'});
    f.git('add','.');f.git('commit','-qm','task configuration');
    const started=await run(f,'Workers');assert.equal(started.status,0,started.stderr);
    const first=await f.make('workers-delivered.zip',{thread:identity.thread,change:{id:'worker-first',attempt:1}});
    await f.ok('receive','--file',first);
    const head=f.sha(),tag=f.git('rev-parse','laoban/thread/workers');
    await f.put('other.txt','new source\n');f.git('add','.');f.git('commit','-qm','intervening change');
    await f.make('workers-next.zip',{thread:identity.thread,change:{id:'worker-next',attempt:1}},'source.txt','next worker change\n');
    await f.make('unrelated.zip',{thread:{id:'other',title:'Other'},change:{id:'unrelated',attempt:1}},'source.txt','other change\n');
    const oldRegistry=await readFile(join(f.root,'.laoban','state','threads.json'),'utf8');
    const before=f.sha(),native=nativeCommandServices(()=>{},()=>{});
    let copied='';
    const result=await runCli(f.root,['task','restart','Workers'],{
        copyToClipboard:async text=>{copied=text;},
        rebaseArchive:async(...args)=>{
            await assert.rejects(access(join(f.root,'.laoban','state','delivery.lock')),{code:'ENOENT'});
            return native.rebaseArchive(...args);
        }
    });
    assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
    const archive=await archiveContents(result.stdout),prompt=archive.get('.laoban/handover/FOR_AI.md');
    assert.equal(copied,prompt);assert.match(result.stdout,/AI prompt copied to clipboard/);
    assert.ok(!result.stdout.includes(prompt));assert.match(result.stdout,/Attach the ZIP above without extracting it/);
    assert.match(prompt,/Project @test\/project: Workers \(workers\)/);
    assert.deepEqual(JSON.parse(archive.get('.laoban/handover/task.json')),identity);
    assert.equal(JSON.parse(archive.get('.laoban/review.json')).commitSha,before);
    assert.equal(archive.get('other.txt'),'new source\n');
    assert.match(prompt,/workers-delivered\.zip/);assert.match(prompt,/verified/);
    const outstanding=prompt.split('### Current outstanding work for this task')[1];
    assert.ok(outstanding);assert.match(outstanding,/workers-next\.zip/);
    assert.doesNotMatch(outstanding,/workers-delivered\.zip|unrelated\.zip/);
    assert.equal(f.sha(),before);assert.equal(f.git('rev-parse','laoban/thread/workers'),tag);assert.equal(tag,head);
    assert.equal(await readFile(join(f.root,'.laoban','state','threads.json'),'utf8'),oldRegistry);
    assert.equal(f.git('status','--porcelain'),'');
    const repeated=await restart(f,'workers');assert.equal(repeated.status,0,repeated.stderr);
    const second=await archiveContents(repeated.stdout);assert.notEqual(second.path,archive.path);
    const sessions=await handoverSessions(f);
    assert.deepEqual(sessions.map(s=>s.result.completionMetadata.taskHandover.action),['start','restart','restart']);
    assert.ok(sessions.every(s=>s.result.succeeded&&s.result.completionMetadata.taskHandover.project===identity.project));
    assert.deepEqual(sessions[1]?.result.completionMetadata.taskHandover,{project:identity.project,thread:identity.thread,action:'restart',archive:archive.path});
    assert.deepEqual((await threadList(f)).filter(r=>r.id==='workers').map(r=>r.revision),[tag]);
});

test('restart validates identity and closed state before archive acquisition; duplicate titles require explicit ID',async t=>{
    const f=await deliveryFixture(runCli,t);await put(f,{prompt:'${task}'});
    const redundant=await restart(f,'Workers','--clip');assert.notEqual(redundant.status,0);
    assert.match(redundant.stderr,/copies the AI prompt automatically; omit --clip/);
    const unknown=await restart(f,'Workers');assert.notEqual(unknown.status,0);assert.match(unknown.stderr,/Unknown development thread/);
    assert.equal((await archives(f)).length,0);
    assert.equal((await run(f,'Workers','--id','workers-one')).status,0);
    assert.equal((await run(f,'Workers','--id','workers-two')).status,0);
    const duplicate=await run(f,'Workers','--id','workers-one');assert.notEqual(duplicate.status,0);
    assert.match(duplicate.stderr,/laoban task restart workers-one/);
    const ambiguous=await restart(f,'Workers');assert.notEqual(ambiguous.status,0);assert.match(ambiguous.stderr,/Ambiguous.*workers-one.*workers-two/);
    await f.ok('thread','close','workers-one');
    const closed=await restart(f,'workers-one');assert.notEqual(closed.status,0);assert.match(closed.stderr,/patch thread reopen workers-one/);
    assert.equal((await archives(f)).length,2);
    await f.ok('thread','reopen','workers-one');
    const result=await restart(f,'workers-one');assert.equal(result.status,0,result.stderr);
    const prompt=(await archiveContents(result.stdout)).get('.laoban/handover/FOR_AI.md');
    assert.match(prompt,/No retained delivery sessions/);assert.match(prompt,/No outstanding actions/);
    assert.equal((await threadList(f)).length,2);
});

test('failed restart records failure without claiming a prepared handover or changing the thread',async t=>{
    const f=await deliveryFixture(runCli,t);await put(f,{prompt:'${task}'});
    assert.equal((await run(f,'Workers')).status,0);
    const before=await threadList(f);
    const r=await runCli(f.root,['task','restart','workers'],{rebaseArchive:async()=>{throw Error('archive unavailable');}});
    assert.notEqual(r.status,0);assert.match(r.stderr,/archive unavailable/);assert.doesNotMatch(r.stdout,/Restart ZIP:/);
    assert.deepEqual(await threadList(f),before);assert.equal((await archives(f)).length,1);
    const rows=await handoverSessions(f);assert.equal(rows.length,2);
    assert.equal(rows[1]?.result.succeeded,false);assert.equal(rows[1]?.result.completionMetadata.taskHandover.archive,undefined);
});

test('restart refuses a handover if HEAD moves during archive preparation',async t=>{
    const f=await deliveryFixture(runCli,t);await put(f,{prompt:'${task}'});
    f.git('add','.');f.git('commit','-qm','task configuration');
    assert.equal((await run(f,'Workers')).status,0);
    const native=nativeCommandServices(()=>{},()=>{});
    const r=await runCli(f.root,['task','restart','workers'],{rebaseArchive:async(...args)=>{
        const archive=await native.rebaseArchive(...args);
        f.git('commit','--allow-empty','-qm','concurrent commit');
        return archive;
    }});
    assert.notEqual(r.status,0);assert.match(r.stderr,/HEAD changed.*retry task restart/);assert.doesNotMatch(r.stdout,/Restart ZIP:/);
    assert.equal((await handoverSessions(f)).at(-1)?.result.succeeded,false);
});
