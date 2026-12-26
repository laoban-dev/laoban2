import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mergeThreadViews,parseThreads,threadViews} from '../src/threads/registry';
import type {ThreadRegistry,ThreadRecord,ThreadReader,ThreadWriter} from '../src/threads/registry';
import {changeThread,nextThreadRecord} from '../src/threads/lifecycle';

const revision='a'.repeat(40);
const record:ThreadRecord={id:'zeta',title:'Zeta',state:'closed',deliveryFile:'last.zip',check:{revision,state:'pending'}};
const registry:ThreadRegistry={version:1,threads:[record]};

test('thread registry validation distinguishes absent, invalid, duplicate and invalid verification records',()=>{
    assert.deepEqual(parseThreads(undefined),{version:1,threads:[]});
    assert.deepEqual(parseThreads(registry),registry);
    assert.throws(()=>parseThreads({version:2,threads:[]}),{message:'Invalid local development-thread registry'});
    for(const threads of [[record,record],[{...record,id:'../bad'}],[{...record,deliveryFile:''}],[{...record,extra:true}]]){
        assert.throws(()=>parseThreads({version:1,threads}),{message:'Invalid local development-thread record'});
    }
    assert.throws(()=>parseThreads({version:1,threads:[{...record,check:{revision,state:'green'}}]}),{message:'Invalid thread verification record'});
});

test('registry overrides tag metadata but preserves its revision and sorts tag-only threads',()=>{
    const tags=['bad/id\t'+revision,'invalid\tHEAD','zeta\t'+revision,'alpha\t'+revision];
    assert.deepEqual(mergeThreadViews(registry,tags),[
        {id:'alpha',title:'alpha',state:'active',revision},{...record,revision}
    ]);
});

test('thread view overlays current verification without rewriting the registry',async()=>{
    const checks:string[]=[];
    const reader:ThreadReader={
        readThreads:async()=>registry,threads:async()=>['zeta\t'+revision,'alpha\t'+revision],
        verificationState:async(_root,r)=>{checks.push(r);return 'passed';}
    };
    assert.deepEqual(await threadViews(reader,'root'),[
        {id:'alpha',title:'alpha',state:'active',revision},
        {...record,revision,check:{revision,state:'passed'}}
    ]);
    assert.deepEqual(checks,[revision]);
    assert.equal(record.check?.state,'pending');
});

test('thread transitions retain delivery metadata and reject unknown or duplicate threads',()=>{
    assert.deepEqual(nextThreadRecord(undefined,'fresh','start'),{id:'fresh',title:'fresh',state:'active'});
    assert.deepEqual(nextThreadRecord({...record,revision},'zeta','reopen'),{...record,state:'active'});
    assert.deepEqual(nextThreadRecord({...record,revision},'zeta','close','Renamed'),{...record,title:'Renamed'});
    assert.throws(()=>nextThreadRecord(record,'zeta','start'),{message:'Thread already exists; use patch thread reopen if closed'});
    assert.throws(()=>nextThreadRecord(undefined,'missing','close'),{message:'Unknown development thread: missing'});
});

test('lifecycle validates before repository access and never writes on refusal',async()=>{
    let reads=0;
    const written:ThreadRegistry[]=[],output:string[]=[];
    const access:ThreadReader&ThreadWriter={
        readThreads:async()=>{reads++;return registry;},threads:async()=>[],
        verificationState:async()=>undefined,writeThreads:async(_root,r)=>{written.push(r);}
    };
    const emit=(text:string)=>{output.push(text);};
    await assert.rejects(changeThread(access,'root',emit,'../bad','start'),{message:'Invalid development thread ID or title'});
    assert.equal(reads,0);
    await assert.rejects(changeThread(access,'root',emit,'zeta','start'),{message:'Thread already exists; use patch thread reopen if closed'});
    assert.deepEqual(written,[]);
    assert.deepEqual(output,[]);
    await changeThread(access,'root',emit,'zeta','reopen');
    assert.deepEqual(written,[{version:1,threads:[{...record,state:'active'}]}]);
    assert.deepEqual(output,['Thread zeta: active\n']);
});
