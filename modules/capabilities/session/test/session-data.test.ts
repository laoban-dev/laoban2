import {test} from 'node:test';
import assert from 'node:assert/strict';
import {win32} from 'node:path';
import {filesystemSessionData,readSessionHistory,withIncompleteSessionTimeout,decodeSessionHistorySnapshot} from '../src';
import type {SessionHistoryAccess,SessionHistorySnapshotStore,SessionHistorySnapshot} from '../src';
import {value} from '@laoban/errors';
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
    const plan={nodes:[{id:'root'}]},childPlan={nodes:[{id:'child'}]};
    f.file(win32.join(dir(root),'plan.json'),JSON.stringify(plan));
    f.file(win32.join(child,'plan.json'),JSON.stringify(childPlan));
    assert.deepEqual(await f.data.plan(root,session),plan);
    assert.deepEqual(await f.data.plan(root,session,invocation),childPlan);
    const reads=f.reads.length;
    assert.equal(await f.data.plan(root,session,'../other'),undefined);
    assert.equal(await f.data.plan(root,session,'002-check'),undefined);
    assert.equal(await f.data.result(root,session,'../other'),undefined);
    assert.equal(await f.data.result(root,session,'002-check'),undefined);
    assert.equal(await f.data.invocation(root,'../other'),undefined);
    assert.deepEqual(await f.data.activity(root,'../other',true),{active:false,events:[]});
    assert.equal(f.reads.length,reads);
    f.file(win32.join(child,'result.json'),'{bad');
    assert.equal(await f.data.result(root,session,invocation),undefined);
});

test('plan evidence uses document memoisation and observes changed or removed plans',async()=>{
    const f=fixture(),path=win32.join(child,'plan.json'),plan={nodes:[{id:'first'}]};
    f.file(path,JSON.stringify(plan));
    assert.deepEqual(await f.data.plan(root,session,invocation),plan);
    assert.deepEqual(await f.data.plan(root,session,invocation),plan);
    assert.deepEqual(f.reads,[path]);
    const updated={nodes:[{id:'second'}]};
    f.file(path,JSON.stringify(updated));
    assert.deepEqual(await f.data.plan(root,session,invocation),updated);
    assert.deepEqual(f.reads,[path,path]);
    f.entries.delete(path);
    assert.equal(await f.data.plan(root,session,invocation),undefined);
    assert.deepEqual(f.reads,[path,path]);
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

test('persistent history reuses completed evidence across processes, discovers exact IDs and revisits incomplete evidence',async()=>{
    const f=fixture(),snapshots=new Map<string,SessionHistorySnapshot>(),inspections:string[]=[];
    let writes=0,now=new Date('2026-12-28T12:00:00Z');
    const store:SessionHistorySnapshotStore={open:async project=>({snapshot:snapshots.get(project),publish:async next=>{writes++;snapshots.set(project,JSON.parse(JSON.stringify(next)));}})};
    const access={...f.access,inspect:async(p:string)=>{inspections.push(p);return f.access.inspect(p);}};
    const fresh=()=>withIncompleteSessionTimeout(filesystemSessionData(access,store),async()=>value(60),{currentTime:()=>now});
    const path=(id:string,name:string)=>win32.join(root,'.laoban','sessions',id,name);
    const record=(id:string,started:string,complete=false)=>{
        f.file(path(id,'session.json'),JSON.stringify({...meta,session:id,started}));
        if(complete)f.file(path(id,'result.json'),JSON.stringify({...result,session:id}));
    };
    for(let i=1;i<=50;i++)record('2026-12-27-'+String(i).padStart(3,'0')+'-check',meta.started,true);
    const expired='2026-12-27-051-check',recent='2026-12-28-001-check',missing='2026-12-26-001-check';
    record(expired,meta.started);record(recent,'2026-12-28T11:50:00Z');f.directory(win32.dirname(path(missing,'session.json')));
    const cold=await fresh().history(root);assert.ok('value' in cold);
    assert.equal(f.reads.length,102);assert.equal(writes,1);
    assert.equal(snapshots.get(root)?.records.length,53);
    assert.ok(snapshots.get(root)?.records.every(row=>!('timedOut' in row)));
    assert.equal(snapshots.get(root)?.capturedAt,now.toISOString());
    f.reads.length=0;inspections.length=0;
    assert.deepEqual(await fresh().history(root),cold);
    assert.deepEqual(f.reads,[path(recent,'session.json')]);
    assert.equal(writes,1,'unchanged projection does not rewrite snapshot');
    assert.ok(inspections.every(p=>!p.includes('2026-12-27-001-check')),'completed directories and documents are not inspected');
    const backdated='2026-12-25-001-check';record(backdated,'2026-12-25T01:00:00Z',true);
    f.file(path(expired,'result.json'),JSON.stringify({...result,session:expired}));
    record(missing,'2026-12-26T12:00:00Z');
    const removed='2026-12-27-002-check';f.entries.delete(win32.dirname(path(removed,'result.json')));
    const refreshed=await fresh().history(root);assert.ok('value' in refreshed);
    assert.equal(refreshed.value.find(row=>row.session===expired)?.succeeded,true);
    assert.equal(refreshed.value.find(row=>row.session===expired)?.timedOut,undefined);
    assert.equal(refreshed.value.find(row=>row.session===missing)?.started,'2026-12-26T12:00:00Z');
    assert.ok(refreshed.value.some(row=>row.session===backdated));
    assert.ok(!refreshed.value.some(row=>row.session===removed));assert.equal(writes,2);
    now=new Date('2026-12-28T13:00:00Z');
    const later=await fresh().history(root);assert.ok('value' in later);
    assert.equal(later.value.find(row=>row.session===recent)?.timedOut,true);
    assert.equal(writes,2,'derived timeout is not persisted');
    assert.deepEqual(await fresh().history(other),{value:[]});
    assert.equal(snapshots.size,1);
});

test('invalid or unavailable snapshots are cold acquisitions; warned records are never frozen',async()=>{
    const f=fixture();f.file(win32.join(dir(root),'session.json'),JSON.stringify(meta));
    f.file(win32.join(dir(root),'result.json'),'{bad');
    let saved:unknown={version:99,records:[]},failOpen=false,failWrite=false,writes=0;
    const store:SessionHistorySnapshotStore={open:async()=>{if(failOpen)throw Error('open');return {snapshot:saved,publish:async next=>{if(failWrite)throw Error('write');writes++;saved=next;}};}};
    const fresh=()=>withIncompleteSessionTimeout(filesystemSessionData(f.access,store),async()=>value(60),{currentTime:()=>new Date('2026-12-28T12:00:00Z')});
    const bad=await fresh().history(root);assert.equal(bad.warnings?.length,1);
    assert.equal(decodeSessionHistorySnapshot(saved)?.records.length,0);
    assert.deepEqual(await fresh().history(root),bad);
    f.file(win32.join(dir(root),'result.json'),JSON.stringify(result));
    const recovered=await fresh().history(root);assert.equal(recovered.warnings,undefined);assert.equal(writes,2);
    const valid=decodeSessionHistorySnapshot(saved);assert.ok(valid);
    for(const invalid of [null,{...valid,version:2},{...valid,capturedAt:'invalid'},{...valid,records:[...valid.records,...valid.records]},
        {...valid,records:[{...valid.records[0],timedOut:true}]},{...valid,records:[{...valid.records[0],session:'../unsafe'}]}]){
        assert.equal(decodeSessionHistorySnapshot(invalid),undefined);
        saved=invalid;assert.deepEqual(await fresh().history(root),recovered);
    }
    saved=undefined;failWrite=true;assert.deepEqual(await fresh().history(root),recovered);
    failOpen=true;assert.deepEqual(await fresh().history(root),recovered);
    const writeCount=writes;
    assert.deepEqual(await fresh().history(root,{bypassSnapshot:true}),recovered);
    assert.equal(writes,writeCount);
});
