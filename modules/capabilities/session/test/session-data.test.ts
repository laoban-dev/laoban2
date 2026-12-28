import {test} from 'node:test';
import assert from 'node:assert/strict';
import {win32} from 'node:path';
import {filesystemSessionData,readSessionHistory} from '../src';
import type {SessionHistoryAccess} from '../src';
import type {EntryKind} from '@laoban/filesystem';

const session='2026-12-27-001-patch-receive',invocation='001-check';
const root='C:\\repo',other='C:\\other';
const dir=(project:string)=>win32.join(project,'.laoban','sessions',session);
const child=win32.join(dir(root),'invocations',invocation);
function fixture(memoise=true){
    const entries=new Map<string,EntryKind>(),contents=new Map<string,string>(),versions=new Map<string,string>(),reads:string[]=[];
    let version=0,lists=0;
    const directory=(path:string)=>{
        for(let p=path;p!==win32.dirname(p);p=win32.dirname(p))entries.set(p,'directory');
    };
    const file=(path:string,text:string)=>{directory(win32.dirname(path));entries.set(path,'file');contents.set(path,text);versions.set(path,String(++version));};
    const access:SessionHistoryAccess={paths:win32,inspect:async p=>entries.get(p),list:async p=>{lists++;return [...entries].filter(([path])=>win32.dirname(path)===p).map(([path,kind])=>({name:win32.basename(path),kind}));},
        ...(memoise?{fileRevision:async(p:string)=>entries.get(p)==='file'?versions.get(p):undefined}:{}),
        readBytes:async p=>{reads.push(p);const text=contents.get(p);if(text===undefined)throw Error('Missing '+p);return new TextEncoder().encode(text);}};
    return {data:filesystemSessionData(access),access,entries,reads,file,directory,lists:()=>lists};
}
const meta={schema:1,session,started:'2026-12-27T12:00:00Z',invocation:{request:{name:'patch'}}};
const result={schema:1,session,completed:'2026-12-27T12:00:01Z',succeeded:true};
test('semantic history preserves legacy warnings, project isolation and fresh results without reading events or logs',async()=>{
    const f=fixture(),file=(name:string,value:unknown)=>f.file(win32.join(dir(root),name),JSON.stringify(value));
    assert.deepEqual(await f.data.history(root),await readSessionHistory(f.access,root));
    file('session.json',meta);f.file(win32.join(dir(root),'events.jsonl'),'{}');f.file(win32.join(dir(root),'logs','large.log'),'not history');
    f.file(win32.join(dir(other),'session.json'),'{bad');
    const incomplete=await f.data.history(root);
    assert.ok('value' in incomplete);assert.equal(incomplete.value[0]?.succeeded,null);
    assert.deepEqual(await f.data.invocation(root,session),meta.invocation);
    file('result.json',result);
    const complete=await f.data.history(root);
    assert.ok('value' in complete);assert.equal(complete.value[0]?.succeeded,true);
    assert.deepEqual(await f.data.result(root,session),result);
    const corrupt=await f.data.history(other);
    assert.ok('value' in corrupt);assert.equal(corrupt.value[0]?.succeeded,null);assert.equal(corrupt.warnings?.length,1);
    assert.ok(f.reads.every(r=>!r.endsWith('events.jsonl')&&!r.endsWith('.log')));
});
test('activity reads active marker and tolerates malformed/truncated JSONL without losing complete events',async()=>{
    const f=fixture(),path=win32.join(dir(root),'events.jsonl');
    f.file(win32.join(dir(root),'.active'),'active');
    assert.deepEqual(await f.data.activity(root,session,true),{active:true,events:[]});
    f.file(path,'{"kind":"first"}\ninvalid\n{"kind":"second"}\n{"kind":');
    assert.deepEqual(await f.data.activity(root,session,true),{active:true,events:[{kind:'first'},{kind:'second'}]});
    assert.deepEqual(await f.data.activity(root,session,false),{active:false,events:[{kind:'first'},{kind:'second'}]});
    f.file(path,'{"kind":"new"}\n');
    assert.deepEqual(await f.data.activity(root,session,true),{active:true,events:[{kind:'new'}]});
});
test('nested invocation evidence is independent and does not follow invalid or linked paths',async()=>{
    const f=fixture(),metadata={...meta,invocationId:invocation},nested={...result,invocationId:invocation};
    f.file(win32.join(child,'invocation.json'),JSON.stringify(metadata));
    f.file(win32.join(child,'result.json'),JSON.stringify(nested));
    f.file(win32.join(dir(root),'result.json'),JSON.stringify(result));
    f.entries.set(win32.join(dir(root),'invocations','002-check'),'symlink');
    f.directory(win32.join(dir(root),'invocations','unrelated'));
    assert.deepEqual(await f.data.invocationIds(root,session),[invocation]);
    assert.deepEqual(await f.data.invocationMetadata(root,session,invocation),metadata);
    assert.deepEqual(await f.data.result(root,session,invocation),nested);
    assert.deepEqual(await f.data.result(root,session),result);
    const reads=f.reads.length;
    assert.equal(await f.data.result(root,session,'../other'),undefined);
    assert.equal(await f.data.result(root,session,'002-check'),undefined);
    assert.equal(await f.data.invocation(root,'../other'),undefined);
    assert.deepEqual(await f.data.activity(root,'../other',true),{active:false,events:[]});
    assert.equal(f.reads.length,reads);
    f.file(win32.join(child,'result.json'),'{bad');
    assert.equal(await f.data.result(root,session,invocation),undefined);
});

test('warm history and direct document access share the same memoised acquisition, with fresh discovery',async()=>{
    const f=fixture();
    for(let i=1;i<=50;i++){
        const id='2026-12-27-'+String(i).padStart(3,'0')+'-patch-receive';
        const path=win32.join(root,'.laoban','sessions',id);
        f.file(win32.join(path,'session.json'),JSON.stringify({...meta,session:id}));
        if(i!==50)f.file(win32.join(path,'result.json'),JSON.stringify({...result,session:id}));
    }
    const cold=await f.data.history(root);
    assert.equal(f.reads.length,99);
    assert.deepEqual(await f.data.history(root),cold);
    assert.equal(f.reads.length,99,'warm scan must not read any unchanged JSON documents');
    assert.equal(f.lists(),2,'discover session names on each history request');
    assert.deepEqual(await f.data.invocation(root,session),meta.invocation);
    assert.deepEqual(await f.data.result(root,session),result);
    assert.equal(f.reads.length,99,'history and direct access must share acquired documents');
    const last='2026-12-27-050-patch-receive',next='2026-12-27-051-patch-receive';
    f.file(win32.join(root,'.laoban','sessions',last,'result.json'),JSON.stringify({...result,session:last}));
    f.file(win32.join(root,'.laoban','sessions',next,'session.json'),JSON.stringify({...meta,session:next}));
    const refreshed=await f.data.history(root);
    assert.equal(f.reads.length,101,'only the newly completed result and new session metadata');
    assert.ok('value' in refreshed);
    assert.equal(refreshed.value.length,51);
    assert.equal(refreshed.value.find(r=>r.session===last)?.succeeded,true);
    assert.equal(refreshed.value.find(r=>r.session===next)?.succeeded,null);
    assert.deepEqual(refreshed,await readSessionHistory(f.access,root));
});

test('memoised documents detect deletion, replacement, links, corruption and repair without fabricating evidence',async()=>{
    const f=fixture(),path=win32.join(dir(root),'result.json');
    f.file(win32.join(dir(root),'session.json'),JSON.stringify(meta));
    f.file(path,JSON.stringify(result));
    assert.deepEqual(await f.data.result(root,session),result);
    f.entries.delete(path);
    assert.equal(await f.data.result(root,session),undefined);
    f.file(path,JSON.stringify({...result,succeeded:false}));
    assert.deepEqual(await f.data.result(root,session),{...result,succeeded:false});
    f.entries.set(path,'symlink');
    const count=f.reads.length;
    assert.equal(await f.data.result(root,session),undefined);
    assert.equal(f.reads.length,count);
    f.file(path,'{bad');
    const bad=await f.data.history(root);
    assert.ok('value' in bad);assert.equal(bad.value[0]?.succeeded,null);
    assert.match(bad.warnings?.[0]??'',/cannot read result.json/);
    const failedReads=f.reads.length;
    assert.deepEqual(await f.data.history(root),bad);
    assert.equal(f.reads.length,failedReads+1,'parse failure must be retried');
    f.file(path,JSON.stringify(result));
    const repaired=await f.data.history(root);
    assert.ok('value' in repaired);assert.equal(repaired.value[0]?.succeeded,true);
    assert.equal(repaired.warnings,undefined);
    f.entries.set(dir(root),'symlink');
    assert.equal(await f.data.result(root,session),undefined);
    const linked=await f.data.history(root);
    assert.ok('value' in linked);assert.deepEqual(linked.value,[]);
});

test('concurrent readers share a load and an acquisition racing a revision change is not remembered',async()=>{
    const f=fixture(),path=win32.join(dir(root),'result.json');
    f.file(path,JSON.stringify(result));
    const data=f.data;
    const both=await Promise.all([data.result(root,session),data.result(root,session)]);
    assert.deepEqual(both,[result,result]);
    assert.equal(f.reads.length,1);
    const fresh=filesystemSessionData({...f.access,readBytes:async p=>{
        const bytes=await f.access.readBytes(p);
        if(f.reads.length===2)f.file(path,JSON.stringify({...result,succeeded:false}));
        return bytes;
    }});
    assert.deepEqual(await fresh.result(root,session),result);
    assert.deepEqual(await fresh.result(root,session),{...result,succeeded:false});
    assert.equal(f.reads.length,3);
    assert.deepEqual(await fresh.result(root,session),{...result,succeeded:false});
    assert.equal(f.reads.length,3);
});

test('unavailable file revisions fall back to fresh reads and independent adapters do not share state',async()=>{
    const f=fixture(false),path=win32.join(dir(root),'result.json');
    f.file(path,JSON.stringify(result));
    assert.deepEqual(await f.data.result(root,session),result);
    assert.deepEqual(await f.data.result(root,session),result);
    assert.equal(f.reads.length,2);
    const unavailable=filesystemSessionData({...f.access,fileRevision:async()=>{throw Error('no revision');}});
    assert.deepEqual(await unavailable.result(root,session),result);
    assert.deepEqual(await unavailable.result(root,session),result);
    assert.equal(f.reads.length,4);
    const versioned=fixture();
    versioned.file(path,JSON.stringify(result));
    assert.deepEqual(await versioned.data.result(root,session),result);
    assert.deepEqual(await filesystemSessionData(versioned.access).result(root,session),result);
    assert.equal(versioned.reads.length,2);
});
