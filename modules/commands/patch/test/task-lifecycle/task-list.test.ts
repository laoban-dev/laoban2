import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {orderedTasks,readTaskList,formatTaskList} from '../../src/threads/task-list';
import type {ListedTask} from '../../src/threads/task-list';

test('task listing orders active first, then closed, by title and exact ID without mutating the source',()=>{
    const input:ListedTask[]=[
        {id:'archive',title:'Aardvark',state:'closed'},
        {id:'z',title:'Zebra',state:'active'},
        {id:'second',title:'Same',state:'active'},
        {id:'first',title:'Same',state:'active'},
        {id:'done',title:'Zebra',state:'closed'}
    ];
    const snapshot=structuredClone(input),rows=orderedTasks(input);
    assert.deepEqual(rows.map(r=>r.id),['first','second','z','archive','done']);
    assert.deepEqual(input,snapshot);
    assert.deepEqual(JSON.parse(formatTaskList(rows,true)),rows);
    assert.equal(formatTaskList([]),'No development tasks.\n');
    assert.deepEqual(JSON.parse(formatTaskList([],true)),[]);
});

test('human output groups tasks with counts and omits empty sections, preserving JSON state',()=>{
    const active:ListedTask={id:'alpha',title:'Alpha',state:'active'};
    const closed:ListedTask={id:'done',title:'Done',state:'closed'};
    assert.equal(formatTaskList([active]),'Live tasks (1)\nTASK   ID\nAlpha  alpha\n');
    assert.equal(formatTaskList([closed]),'Closed tasks (1)\nTASK  ID\nDone  done\n');
    assert.equal(formatTaskList([active,closed]),
        'Live tasks (1)\nTASK   ID\nAlpha  alpha\n\nClosed tasks (1)\nTASK  ID\nDone  done\n');
    assert.deepEqual(JSON.parse(formatTaskList([active,closed],true)),[active,closed]);
});

test('list acquisition uses the registry and recognised tags, not check fields or evidence',async()=>{
    const revision='a'.repeat(40);
    const rows=await readTaskList({
        readThreads:async()=>({version:1,threads:[{id:'closed',title:'Closed',state:'closed',check:{revision,state:'failed'},deliveryFile:'old.zip'}]}),
        threads:async()=>['closed\t'+revision,'tag-only\t'+revision]
    },'root','git-dir');
    assert.deepEqual(rows,[{id:'tag-only',title:'tag-only',state:'active'},{id:'closed',title:'Closed',state:'closed'}]);
});

test('task list is read-only, reflects close/reopen, and does not acquire attention evidence',async t=>{
    const f=await deliveryFixture(runCli,t);
    const noEvidence={readDeliverySessions:async()=>assert.fail('task list must not read session history'),
        readPlannerEvidence:async()=>assert.fail('task list must not run the planner')};
    const list=(...args:string[])=>runCli(f.temp,['task','list','--directory',f.root,...args],noEvidence);
    const empty=await list('--json');
    assert.equal(empty.status,0,empty.stderr);assert.deepEqual(JSON.parse(empty.stdout),[]);
    await f.ok('thread','start','zebra','--title','Zebra');
    await f.ok('thread','start','alpha','--title','Alpha');
    await f.ok('thread','start','closed','--title','Aardvark');
    const closed=await runCli(f.root,['task','close','closed']);assert.equal(closed.status,0,closed.stderr);
    // A downloaded ZIP is not a registered task.
    await f.make('unreceived.zip',{thread:{id:'unreceived',title:'Incoming'}});
    const path=join(f.root,'.laoban','state','threads.json'),before=await readFile(path,'utf8'),head=f.sha();
    const result=await list();
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/Live tasks \(2\)\nTASK\s+ID\nAlpha\s+alpha\nZebra\s+zebra\n\nClosed tasks \(1\)\nTASK\s+ID\nAardvark\s+closed\n/);
    assert.doesNotMatch(result.stdout,/STATUS/);
    assert.doesNotMatch(result.stdout,/Incoming|unreceived|HEAD|verified/);
    const json=await list('--json');assert.equal(json.status,0,json.stderr);
    assert.deepEqual(JSON.parse(json.stdout),[
        {id:'alpha',title:'Alpha',state:'active'},
        {id:'zebra',title:'Zebra',state:'active'},
        {id:'closed',title:'Aardvark',state:'closed'}
    ]);
    assert.equal(await readFile(path,'utf8'),before);assert.equal(f.sha(),head);
    const reopened=await runCli(f.root,['task','reopen','closed']);assert.equal(reopened.status,0,reopened.stderr);
    const after=await list('--json');assert.equal(after.status,0,after.stderr);
    assert.deepEqual((JSON.parse(after.stdout) as ListedTask[]).map(r=>[r.id,r.state]),[['closed','active'],['alpha','active'],['zebra','active']]);
    assert.match((await runCli(f.root,['task','--help'])).stdout,/list\s+\[options\]/);
});
