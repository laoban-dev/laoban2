import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appendFile,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture,runCli} from '../../test-support/typed-fixture';
import {linkedStatus} from '../../test-support/task-resolve-support';
import {allocatePatchId,parsePatchIds} from '../../src/patch-ids';
import type {TaskPatch} from '../../src/task-activity';

test('counter is monotonic; retained sessions alone identify earlier allocations',()=>{
    const old:TaskPatch={key:'task/old',number:99,session:'old',filename:'old.zip',state:'rebase required',started:null,completed:null};
    const first=allocatePatchId(undefined,[old],30,'task/new');
    assert.deepEqual(first,{number:100,counter:{version:1,next:101}});
    assert.deepEqual(allocatePatchId(first.counter,[old],999,'task/old'),{number:99,counter:first.counter});
    assert.deepEqual(allocatePatchId(first.counter,[],0,'task/old'),{number:101,counter:{version:1,next:102}});
    assert.equal(allocatePatchId(undefined,[],40,'task/new').number,40);
    assert.deepEqual(parsePatchIds({version:1,next:186}),{version:1,next:186});
    assert.throws(()=>parsePatchIds({version:1,next:4,numbers:{a:3,b:3}}),/Invalid patch identity registry/);
    assert.throws(()=>parsePatchIds({version:1,next:4,numbers:{a:4}}),/Invalid patch identity registry/);
});

test('rebases and retries reuse retained IDs; pruning loses associations but never reuses numbers',async t=>{
    const f=await fixture(t);
    const conflict=await f.make('old.zip');
    await f.put('source.txt','human edit\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive','--file',conflict);
    const old=(await linkedStatus(f)).items.find(i=>i.filename==='old.zip')!;
    const path=join(f.root,'.laoban','state','patch-ids.json'),sessions=join(f.root,'.laoban','sessions');
    const counter=async()=>JSON.parse(await readFile(path,'utf8')) as {version:number;next:number};
    assert.deepEqual(await counter(),{version:1,next:old.number+1});
    await rm(conflict);
    const retry=await f.make('rebased.zip',{change:{id:'first',attempt:2}},'source.txt','rebased\n');
    await f.ok('receive','--file',retry,'--defer-check');
    const rebased=(await linkedStatus(f)).items.find(i=>i.filename==='rebased.zip')!;
    assert.equal(rebased.number,old.number);
    assert.deepEqual(await counter(),{version:1,next:old.number+1});
    await f.ok('verify');
    assert.deepEqual(await counter(),{version:1,next:old.number+1});
    for(const name of await readdir(sessions))await rm(join(sessions,name),{recursive:true,force:true});
    const pruned=await runCli(f.root,['task','status']);
    assert.equal(pruned.status,0,pruned.stderr);
    assert.match(pruned.stdout,/rebased\.zip.*fix: verified change/);
    assert.doesNotMatch(pruned.stdout,new RegExp('#'+old.number+' rebased\\.zip'));
    const next=await f.make('new.zip',{change:{id:'new',attempt:1}},'other.txt','new\n');
    await f.ok('receive','--file',next,'--defer-check');
    const current=(await linkedStatus(f)).items.find(i=>i.filename==='new.zip')!;
    assert.equal(current.number,old.number+1);
    assert.deepEqual(await counter(),{version:1,next:old.number+2});
    const before=await readFile(path,'utf8');await f.ok('status');assert.equal(await readFile(path,'utf8'),before);
    const invalid=await f.make('invalid-registry.zip',{change:{id:'broken',attempt:1}},'other.txt','last\n');
    const head=f.sha();await writeFile(path,'{"version":1,"next":0}');
    const failed=await f.bad('receive','--file',invalid,'--defer-check');
    assert.match(failed.stderr+failed.stdout,/Invalid patch identity registry/);
    assert.equal(f.sha(),head);assert.equal(f.git('status','--porcelain'),'');
});

test('old map migrates into session evidence without renumbering, even without a new ZIP; interrupted migration is retryable',async t=>{
    const f=await fixture(t),one=await f.make('one.zip');await f.ok('receive','--file',one,'--defer-check');
    const session=(await linkedStatus(f)).items.find(i=>i.filename==='one.zip')!.session;
    const dir=join(f.root,'.laoban','sessions',session),events=join(dir,'events.jsonl'),result=join(dir,'result.json');
    const untouched=await readFile(result,'utf8');
    const path=join(f.root,'.laoban','state','patch-ids.json');
    const legacy={version:1,next:186,numbers:{'review/first':99,'deleted/old':100}};
    await writeFile(path,JSON.stringify(legacy));await rm(one);
    assert.equal((await linkedStatus(f)).items.find(i=>i.filename==='one.zip')?.number,99);
    // Simulate an interrupted trailing append: the map must survive until all
    // migration events can actually be reread, then retry without losing 99.
    await appendFile(events,'{"incomplete":');
    const failed=await f.bad('receive','--defer-check');
    assert.match(failed.stderr+failed.stdout,/Unable to persist patch number/);
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),legacy);
    await f.ok('receive','--defer-check');
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{version:1,next:186});
    assert.equal(await readFile(result,'utf8'),untouched);
    assert.equal((await linkedStatus(f)).items.find(i=>i.filename==='one.zip')?.number,99);
    const next=await f.make('two.zip',{change:{id:'second',attempt:1}},'other.txt','next\n');
    await f.ok('receive','--file',next,'--defer-check');
    assert.equal((await linkedStatus(f)).items.find(i=>i.filename==='two.zip')?.number,186);
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{version:1,next:187});
});

test('migration preserves an unfinished delivery even if its final result arrives afterwards',async t=>{
    const f=await fixture(t),one=await f.make('one.zip');await f.ok('receive','--file',one,'--defer-check');
    const session=(await linkedStatus(f)).items.find(i=>i.filename==='one.zip')!.session;
    const directory=join(f.root,'.laoban','sessions',session),result=join(directory,'result.json');
    const original=await readFile(result,'utf8');
    await rm(result);await writeFile(join(directory,'.active'),'active\n');
    const path=join(f.root,'.laoban','state','patch-ids.json');
    await writeFile(path,JSON.stringify({version:1,next:186,numbers:{'review/first':99}}));
    await rm(one);await f.ok('receive','--defer-check');
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{version:1,next:186});
    assert.equal((await linkedStatus(f)).items.find(i=>i.filename==='one.zip')?.number,99);
    // An older process can finish after the counter is migrated. The session
    // migration event retains precedence over its old result.
    await rm(join(directory,'.active'));await writeFile(result,original);
    assert.equal((await linkedStatus(f)).items.find(i=>i.filename==='one.zip')?.number,99);
});
