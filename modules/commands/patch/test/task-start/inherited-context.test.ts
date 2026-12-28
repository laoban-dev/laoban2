import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir,access} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeArchive} from '@laoban/zip-io';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {nativeCommandServices,archives,put,threadList} from '../../test-support/task-start-support';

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
        await assert.rejects(access(join(f.root,'.laoban','state','delivery.lock')),e=>e instanceof Error&&'code' in e&&e.code==='ENOENT');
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
    assert.match(await f.ok('status'),/Remote Workers/);
    await f.ok('receive','--file',file);
    assert.notEqual(f.sha(),before);assert.equal(f.git('rev-parse','laoban/thread/remote-workers'),f.sha());
    assert.equal((await threadList(f))[0]?.title,'Remote Workers');
});
