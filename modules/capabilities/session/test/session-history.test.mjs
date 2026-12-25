import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,writeFile,rm,symlink,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,win32} from 'node:path';
const require=createRequire(import.meta.url);
const {decodeSessionHistory,readSessionHistory,readSessionInvocation,selectSessionHistory}=require('../src/index');
const {nativePathOperations,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries}=require('@laoban/filesystem-local');
const access={paths:nativePathOperations,inspect:inspectLocalPath,readBytes:readLocalBinaryFile,list:readLocalDirectoryEntries};
const ok=r=>{assert.ok(!r.errors,JSON.stringify(r));return r.value};
const id=n=>'2026-12-24-'+String(n).padStart(3,'0')+'-check';
const at=n=>'2026-12-24T00:00:'+String(n).padStart(2,'0')+'.000Z';
const metadata=(n,started=at(n))=>({schema:1,session:id(n),started,invocation:{request:{name:'check'}}});
const result=(n,succeeded=true)=>({schema:1,session:id(n),completed:at(n),succeeded,commandsSucceeded:succeeded,evidenceSucceeded:true});
const row=(n,started=at(n))=>ok(decodeSessionHistory(id(n),metadata(n,started),undefined));
function* permutations(xs){if(!xs.length){yield [];return;}for(let i=0;i<xs.length;i++)for(const rest of permutations(xs.filter((_,j)=>j!==i)))yield [xs[i],...rest];}
test('session history sorting/limiting is permutation invariant, non-mutating, chronological, filter before limit',()=>{
    const rows=[row(1,at(8)),row(2,at(5)),row(3,at(9)),row(4,at(2)),row(5,at(3))];
    for(const p of permutations(rows)){
        const original=p.slice();
        assert.deepEqual(selectSessionHistory(p,()=>true,3).map(r=>r.session),[id(3),id(1),id(2)]);
        assert.deepEqual(selectSessionHistory(p,r=>r.session!==id(3),2).map(r=>r.session),[id(1),id(2)]);
        assert.deepEqual(p,original);
    }
    const fallback=[999,1000,9].map(n=>ok(decodeSessionHistory(id(n),undefined,undefined)));
    assert.deepEqual(selectSessionHistory(fallback,()=>true,null).map(r=>r.session),[id(1000),id(999),id(9)]);
    assert.equal(ok(decodeSessionHistory(id(1),undefined,result(1,false))).succeeded,false);
    assert.equal(ok(decodeSessionHistory(id(1),metadata(1),undefined)).succeeded,null);
    assert.equal(ok(decodeSessionHistory(id(1),metadata(1),result(2))).succeeded,null);
    assert.equal(ok(decodeSessionHistory(id(1),metadata(1),{...result(1),completed:'bad'})).succeeded,null);
});
test('read history without mutation: missing, metadata-only, result-only, corrupt, unrecorded and legacy sessions; ignore links',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-session-history-'));t.after(()=>rm(root,{recursive:true,force:true}));
    assert.deepEqual(ok(await readSessionHistory(access,root)),[]);
    const sessions=join(root,'.laoban','sessions');await mkdir(sessions,{recursive:true});
    for(let n=1;n<=5;n++)await mkdir(join(sessions,id(n)));
    const write=(n,name,doc)=>writeFile(join(sessions,id(n),name),JSON.stringify(doc));
    await write(1,'session.json',metadata(1));await write(1,'result.json',result(1,false));
    await write(2,'session.json',metadata(2));
    await write(3,'result.json',result(3));
    await writeFile(join(sessions,id(4),'session.json'),'{bad');
    await write(4,'result.json',result(4,false));
    await symlink(join(sessions,id(1)),join(sessions,id(6)),'junction');
    await mkdir(join(sessions,'unrelated'));
    const before=await readdir(sessions),history=await readSessionHistory(access,root),rows=ok(history);
    assert.equal(rows.length,5);assert.equal(history.warnings.length,1);
    assert.deepEqual(rows.map(r=>[r.session,r.succeeded]).sort(),[[id(1),false],[id(2),null],[id(3),true],[id(4),false],[id(5),null]]);
    assert.deepEqual(await readSessionInvocation(access,root,id(1)),metadata(1).invocation);
    assert.equal(await readSessionInvocation(access,root,id(6)),undefined);
    assert.equal(await readSessionInvocation(access,root,'../bad'),undefined);
    assert.deepEqual(await readdir(sessions),before);
});

test('session history follows the injected path syntax without host filesystem access',async()=>{
    const root='C:\\Repo',session=id(1),directory=win32.join(root,'.laoban','sessions'),child=win32.join(directory,session);
    const documents=new Map([[win32.join(child,'session.json'),metadata(1)],[win32.join(child,'result.json'),result(1)]]);
    const dirs=new Set([win32.join(root,'.laoban'),directory,child]);
    const historyAccess={paths:win32,inspect:async path=>dirs.has(path)?'directory':documents.has(path)?'file':undefined,
        list:async path=>{assert.equal(path,directory);return [{name:session,kind:'directory'}];},
        readBytes:async path=>new TextEncoder().encode(JSON.stringify(documents.get(path)))};
    const rows=ok(await readSessionHistory(historyAccess,root));
    assert.equal(rows.length,1);
    assert.equal(rows[0].succeeded,true);
    assert.deepEqual(await readSessionInvocation(historyAccess,root,session),metadata(1).invocation);
});
