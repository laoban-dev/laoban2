import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {readdir,readFile,mkdir,access} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeArchive} from '@laoban/zip-io';
import type {ChangeManifest,PatchServices} from '../src';

// Existing shared fixtures remain JavaScript. Keep their boundary typed
// until that independent fixture migration is completed.
interface CliResult {status:number;stdout:string;stderr:string}
type RunCli=(root:string,args:readonly string[],overrides?:Partial<PatchServices>)=>Promise<CliResult>;
interface Fixture {
    root:string;
    git:(...args:string[])=>string;
    put:(path:string,contents:string)=>Promise<void>;
    sha:()=>string;
    make:(name:string,overrides:Partial<ChangeManifest>)=>Promise<string>;
    ok:(...args:string[])=>Promise<string>;
}
interface ThreadRow {id:string;title:string;state:string;revision?:string}
const {deliveryFixture}=require('../test-support/delivery-fixture.mjs') as {
    deliveryFixture:(run:RunCli,t:TestContext)=>Promise<Fixture>
};
const {runCli}=require('../test-support/cli-fixture.mjs') as {runCli:RunCli};
const {nativeCommandServices}=require('../test-support/commands.cjs') as {
    nativeCommandServices:(output:PatchServices['output'],error:PatchServices['error'])=>Pick<PatchServices,'rebaseArchive'>
};
const archives=async(f:Fixture)=>(await readdir(f.root)).filter(n=>n.startsWith('review-')&&n.endsWith('.zip'));
const run=(f:Fixture,...args:string[])=>runCli(f.root,['task','start',...args]);
const put=async(f:Fixture,doc:unknown)=>f.put('.laoban/init.yaml',JSON.stringify(doc));
const threadList=async(f:Fixture):Promise<ThreadRow[]>=>JSON.parse(await f.ok('threads','--json')) as ThreadRow[];

test('task start inherits a diamond once, adds local context and gives subsequent deliveries the existing thread',async t=>{
    const f=await deliveryFixture(runCli,t);
    await mkdir(join(f.root,'.laoban','shared'));
    await f.put('.laoban/shared/base.yaml',JSON.stringify({prompt:'Overridden',guidelines:[{type:'text',text:'Shared engineering principles'}]}));
    await f.put('.laoban/shared/left.yaml',JSON.stringify({parents:['base'],guidelines:[{type:'text',text:'Left guidance'}]}));
    await f.put('.laoban/shared/right.yaml',JSON.stringify({parents:['base'],guidelines:[{type:'text',text:'Right guidance'}]}));
    await f.put('.laoban/AI_DELIVERY.md','Delivery instructions');
    await f.put('ignored-note.txt','Explicitly selected local content');
    await f.put('.gitignore',(await readFile(join(f.root,'.gitignore'),'utf8'))+'ignored-note.txt\n');
    await put(f,{parents:['shared/left','shared/right'],prompt:'Project ${project}: ${task} (${taskId})',
        guidelines:[{type:'text',text:'Local guidance'}],productDescription:[{type:'google-doc',title:'Product vision',url:'https://docs.google.com/document/d/example-id/edit'}],
        deliveryInstructions:[{type:'file',path:'.laoban/AI_DELIVERY.md'},{type:'file',path:'ignored-note.txt'}]});
    f.git('add','.');f.git('commit','-qm','task context');const before=f.sha();
    const native=nativeCommandServices(()=>{},()=>{});
    const r=await runCli(f.root,['task','start','Remote Workers'],{rebaseArchive:async(...args)=>{
        await assert.rejects(access(join(f.root,'.git','laoban-delivery.lock')),e=>e instanceof Error&&'code' in e&&e.code==='ENOENT');
        return native.rebaseArchive(...args);
    }});
    assert.equal(r.status,0,r.stderr+'\n'+r.stdout);assert.match(r.stdout,/Project @test\/project: Remote Workers \(remote-workers\)/);
    assert.match(r.stdout,/Starter ZIP:/);assert.equal(f.sha(),before);
    assert.equal((await archives(f)).length,1);assert.equal(f.git('status','--porcelain'),'');
    const archive=(await archives(f))[0];assert.ok(archive);
    const entries=decodeArchive(await readFile(join(f.root,archive)));
    const get=(path:string)=>{const entry=entries.find(x=>x.path===path);assert.ok(entry,'Missing archive entry: '+path);return new TextDecoder().decode(entry.bytes);};
    const prompt=get('.laoban/handover/FOR_AI.md');
    assert.ok(r.stdout.endsWith(prompt));
    assert.equal(prompt.match(/Shared engineering principles/g)?.length,1);
    assert.ok(prompt.indexOf('Shared engineering principles')<prompt.indexOf('Left guidance'));
    assert.ok(prompt.indexOf('Left guidance')<prompt.indexOf('Right guidance'));
    assert.ok(prompt.indexOf('Right guidance')<prompt.indexOf('Local guidance'));
    assert.match(prompt,/Read Google Docs: Product vision — https:\/\/docs.google.com\/document\/d\/example-id\/edit/);
    assert.doesNotMatch(prompt,/Overridden/);
    assert.equal(get('.laoban/handover/context/ignored-note.txt'),'Explicitly selected local content');
    assert.ok(!entries.some(e=>e.path==='ignored-note.txt'));
    assert.equal(get('.laoban/handover/context/.laoban/AI_DELIVERY.md'),'Delivery instructions');
    assert.equal(get('source.txt'),'original\n');
    assert.deepEqual(JSON.parse(get('.laoban/handover/task.json')),{version:1,project:'@test/project',thread:{id:'remote-workers',title:'Remote Workers'}});
    assert.equal(JSON.parse(get('.laoban/review.json')).commitSha,before);
    assert.deepEqual((await threadList(f)).map(({id,title,state,revision})=>({id,title,state,revision})),[{id:'remote-workers',title:'Remote Workers',state:'active',revision:undefined}]);
    assert.equal(f.git('tag','--list'),'');
    const file=await f.make('worker-change.zip',{thread:{id:'remote-workers',title:'Remote Workers'}});
    assert.match(await f.ok('status'),/remote-workers — Remote Workers/);
    await f.ok('receive','--file',file);
    assert.notEqual(f.sha(),before);assert.equal(f.git('rev-parse','laoban/thread/remote-workers'),f.sha());
    assert.equal((await threadList(f))[0]?.title,'Remote Workers');
});

test('invalid config, missing file, unsafe path, unknown variable and inheritance cycle create no thread or archive',async t=>{
    const f=await deliveryFixture(runCli,t);
    const scenarios=[
        [{prompt:'hi',context:[{type:'file',path:'../outside.txt'}]},/project-relative path/],
        [{prompt:'hi',context:[{type:'file',path:'missing.txt'}]},/not found/],
        [{prompt:'hi',context:[{type:'google-doc',title:'Misleading',url:'https://example.com/not-a-doc'}]},/Google Docs URL/],
        [{prompt:'${unknown}'},/Unknown init.yaml prompt variable/],
        [{context:[]},/prompt is required/],
        [{prompt:'hi',parents:['init']},/cycle/i],
        [{prompt:'hi',context:[{type:'text',text:'ok',typo:true}]},/expected file/]
    ] as const;
    for(const [doc,expected] of scenarios){
        await put(f,doc);
        const r=await run(f,'Task');assert.notEqual(r.status,0,r.stdout);assert.match(r.stderr,expected);
        assert.deepEqual(await threadList(f),[]);assert.deepEqual(await archives(f),[]);
    }
});

test('duplicate titles do not create another archive; explicit ID allows separate tasks',async t=>{
    const f=await deliveryFixture(runCli,t);await put(f,{prompt:'${task}'});
    let r=await run(f,'My task');assert.equal(r.status,0,r.stderr);
    r=await run(f,'My task');assert.notEqual(r.status,0);assert.match(r.stderr,/already exists/);assert.equal((await archives(f)).length,1);
    r=await run(f,'My task','--id','other-task');assert.equal(r.status,0,r.stderr);
    assert.deepEqual((await threadList(f)).map(x=>x.id),['my-task','other-task']);assert.equal((await archives(f)).length,2);
});

test('an archive failure does not register the task',async t=>{
    const f=await deliveryFixture(runCli,t);await put(f,{prompt:'${task}'});
    const r=await runCli(f.root,['task','start','No archive'],{rebaseArchive:async()=>{throw Error('archive unavailable');}});
    assert.notEqual(r.status,0);assert.match(r.stderr,/archive unavailable/);assert.deepEqual(await threadList(f),[]);
});
