import {test} from 'node:test';
import assert from 'node:assert/strict';
import {utimes} from 'node:fs/promises';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {status,taskStatus,resolve,other} from '../../test-support/task-resolve-support';

test('resolve defaults to the latest failure, -1 selects the previous, failed clipboard remains actionable',async t=>{
    const f=await deliveryFixture(runCli,t);
    const first=await f.make('first.zip'),second=await f.make('second.zip',other,'other.txt');
    await utimes(first,1,1);await utimes(second,2,2);
    await f.put('source.txt','human\n');await f.put('other.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');
    const rows=(await status(f)).items,one=rows.find(r=>r.filename==='first.zip')!,two=rows.find(r=>r.filename==='second.zip')!;
    assert.ok(one.number>0&&two.number>0);assert.notEqual(one.number,two.number);
    assert.equal((await taskStatus(f))[0]?.id,'migration');
    assert.equal((await taskStatus(f,'review|migration')).length,2);
    const bad=await resolve(f,undefined,async()=>{throw Error('clipboard unavailable');});
    assert.notEqual(bad.status,0);assert.match(bad.stderr,/clipboard unavailable/);
    const prompts:string[]=[];
    const copy=async(text:string)=>{prompts.push(text);};
    const previous=await resolve(f,'-1',copy);
    assert.equal(previous.status,0,previous.stdout+'\n'+previous.stderr);
    assert.match(prompts[0]!,/Patch #\d+: first.zip/);
    const latest=await resolve(f,undefined,copy);assert.equal(latest.status,0,latest.stderr);
    assert.match(prompts[1]!,/Patch #\d+: second.zip/);
    assert.match(latest.stdout,/Selected most recent outstanding failure/);
    assert.match(latest.stdout,/Upload current source ZIP:/);
    assert.match(await f.ok('status'),/Resolution requested \(clipboard prepared\)/);
    const task=(await taskStatus(f,'migration'))[0]!;
    assert.equal(task.resolutions.length,2);assert.equal(task.resolutions[0]?.copied,true);assert.equal(task.resolutions[1]?.copied,false);
    assert.ok(task.resolutions.every(r=>r.session.endsWith('-task-resolve')));
    assert.equal(f.git('status','--porcelain'),'');
});

test('repeated plain resolve advances through two rebases and exhaustion preserves the clipboard',async t=>{
    const f=await deliveryFixture(runCli,t);
    const first=await f.make('first.zip'),second=await f.make('second.zip',other,'other.txt');
    await utimes(first,1,1);await utimes(second,2,2);
    await f.put('source.txt','human\n');await f.put('other.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');
    const rows=(await status(f)).items,one=rows.find(r=>r.filename==='first.zip')!,two=rows.find(r=>r.filename==='second.zip')!;
    const prompts:string[]=[];
    const copy=async(text:string)=>{prompts.push(text);};
    for(const [row,key] of [[two,'migration/second'],[one,'review/first']] as const){
        const result=await resolve(f,undefined,copy);
        assert.equal(result.status,0,result.stderr);
        assert.match(prompts.at(-1)!,new RegExp('Patch #'+row.number+': '+row.filename));
        assert.match(prompts.at(-1)!,new RegExp('key: '+key));
    }
    const exhausted=await resolve(f,undefined,copy);
    assert.equal(exhausted.status,0,exhausted.stderr);
    assert.match(exhausted.stdout,/No new resolution requests/);
    assert.match(exhausted.stdout,/Use task resolve <number>/);
    assert.equal(prompts.length,2);
    const replay=await resolve(f,String(two.number),copy);
    assert.equal(replay.status,0,replay.stderr);
    assert.equal(prompts.length,3);
    assert.match(prompts.at(-1)!,new RegExp('Patch #'+two.number+': second.zip'));
    const final=(await status(f)).items;
    assert.equal(final.filter(i=>i.resolution?.copied).length,2);
    assert.equal(f.git('status','--porcelain'),'');
});
