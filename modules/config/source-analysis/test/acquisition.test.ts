import {test} from 'node:test';
import assert from 'node:assert/strict';
import {errors,value,valueOrThrow} from '@laoban/errors';
import {discoverModuleSources,groupOwnedSources,readSourceFacts} from '../src';

test('ownership is independent of policy, deduplicated and ordered by closest directory',()=>{
    const modules=[{name:'outer',directory:'a'},{name:'inner',directory:'a/child'},{name:'other',directory:'ab'}];
    const paths=['a/z.ts','a/child/test/t.ts','unowned.ts','a/a.ts','ab/file.ts','a/a.ts'];
    assert.deepEqual([...groupOwnedSources(modules,paths)],[
        ['outer',[{file:'a/a.ts',relativeFile:'a.ts'},{file:'a/z.ts',relativeFile:'z.ts'}]],
        ['inner',[{file:'a/child/test/t.ts',relativeFile:'test/t.ts'}]],
        ['other',[{file:'ab/file.ts',relativeFile:'file.ts'}]]
    ]);
    assert.deepEqual([...groupOwnedSources([{name:'root',directory:'.'},...modules],['x.ts','a/y.ts'])],[
        ['outer',[{file:'a/y.ts',relativeFile:'y.ts'}]],['root',[{file:'x.ts',relativeFile:'x.ts'}]]
    ]);
});

test('one discovery carries warnings and retains a real list failure',async()=>{
    const modules=[{name:'root',directory:'.'}];
    let calls=0;
    const found=await discoverModuleSources('root',modules,{list:async root=>{
        assert.equal(root,'root');calls++;return {value:['a.ts'],warnings:['partial warning']};
    }});
    assert.equal(calls,1);
    assert.deepEqual(found,{value:new Map([['root',[{file:'a.ts',relativeFile:'a.ts'}]]]),warnings:['partial warning']});
    assert.deepEqual(await discoverModuleSources('root',modules,{list:async()=>errors('unreadable')}),errors('unreadable'));
    const thrown=await discoverModuleSources('root',modules,{list:async()=>{throw Error('disk failed');}});
    assert.deepEqual('errors' in thrown?thrown.errors:[],['List sources error disk failed']);
});

test('read once and analyse once, without a policy or a particular facts type',async()=>{
    const calls:string[]=[];
    const observed=await readSourceFacts('root','a.ts',{read:async(root,file)=>{
        calls.push(root+'/'+file);return {value:{file,text:'abc'},warnings:['read warning']};
    }},source=>{
        calls.push(source.file);return {value:source.text.length,warnings:['analysis warning']};
    });
    assert.deepEqual(calls,['root/a.ts','a.ts']);
    assert.deepEqual(observed,{value:3,warnings:['read warning','analysis warning']});
});

test('failed read never runs analysis; thrown and returned analysis errors remain evidence',async()=>{
    assert.deepEqual(await readSourceFacts('.', 'bad.ts',{read:async()=>errors('read failed')},
        ()=>assert.fail('analysed after read failure')),errors('read failed'));
    const sources={read:async(_root:string,file:string)=>value({file,text:'bad'})};
    assert.deepEqual(await readSourceFacts('.','bad.ts',sources,()=>errors('syntax error')),errors('syntax error'));
    const thrown=await readSourceFacts('.','bad.ts',sources,()=>{throw Error('parser failed');});
    assert.deepEqual('errors' in thrown?thrown.errors:[],['Analyse bad.ts error parser failed']);
    assert.equal(valueOrThrow(await readSourceFacts('.','good.ts',sources,()=>value(4))),4);
});
