import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile,lstat,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {nativeDeliveryAccess,gitProjectRoot} from '../src/index';

const adapter=()=>nativeDeliveryAccess(gitProjectRoot);
const revision='a'.repeat(40),other='b'.repeat(64);
async function fixture(t:TestContext){
    const parent=await mkdtemp(join(tmpdir(),'laoban-state-'));
    t.after(()=>rm(parent,{recursive:true,force:true}));
    const root=join(parent,'worktree'),legacy=join(parent,'separate-git');
    await mkdir(root);
    const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true});
    git('init','-q','--separate-git-dir',legacy);
    const state=join(root,'.laoban','state');
    return {root,legacy,state,git};
}
const gone=(path:string)=>assert.rejects(lstat(path),{code:'ENOENT'});
test('relocates every legacy record byte for byte, including unreferenced checks; concurrent first access is safe',async t=>{
    const f=await fixture(t);
    const files=[
        ['laoban-threads.json','threads.json','{"version":1,"threads":[{"id":"workers","title":"Workers","state":"closed"}]}\r\n'],
        ['laoban-patch-ids.json','patch-ids.json','{"version":1,"next":201,"numbers":{"a/b":200}}\n'],
        ['laoban-delivery.json','delivery.json','{"version":1,"path":"pending £.zip"}\n'],
        ['laoban-check-'+revision+'.json','checks/'+revision+'.json','{"revision":"'+revision+'","state":"failed"}\n'],
        ['laoban-check-'+other+'.json','checks/'+other+'.json','{"revision":"'+other+'","state":"pending"}\n']
    ] as const;
    for(const [name,,bytes] of files)await writeFile(join(f.legacy,name),bytes);
    await writeFile(join(f.legacy,'laoban-unrelated.json'),'untouched');
    const a=adapter(),b=adapter(),location=await a.repository(f.root);
    await Promise.all([a.readThreads(f.root,location.gitDirectory),b.readPatchIds(f.root,location.gitDirectory)]);
    for(const [name,target,bytes] of files){
        assert.equal(await readFile(join(f.state,target),'utf8'),bytes);
        await gone(join(f.legacy,name));
    }
    assert.equal(await readFile(join(f.legacy,'laoban-unrelated.json'),'utf8'),'untouched');
    assert.equal(await a.verificationState(f.root,revision,location.gitDirectory),'failed');
    assert.equal(await a.verificationState(f.root,other,location.gitDirectory),'pending');
    assert.deepEqual(await a.readReceipt(f.root,location.gitDirectory),{version:1,path:'pending £.zip'});
    await a.clearReceipt(f.root,location.gitDirectory);
    assert.equal(await adapter().readReceipt(f.root),undefined);
    await a.writePatchIds(f.root,{version:1,next:202},location.gitDirectory);
    assert.deepEqual(await adapter().readPatchIds(f.root),{version:1,next:202});
    assert.equal(f.git('status','--porcelain'),'');
    assert.deepEqual((await readdir(f.state)).sort(),['.gitignore','checks','patch-ids.json','threads.json'].sort());
    await gone(join(f.legacy,'laoban-delivery.lock'));
});
test('current state wins and differing legacy bytes are archived without loss',async t=>{
    const f=await fixture(t);
    await mkdir(f.state,{recursive:true});
    const legacy=join(f.legacy,'laoban-threads.json'),current=join(f.state,'threads.json');
    const old='{"version":1,"threads":[]}';
    const retained='{"version":1,"threads":[{"id":"keep"}]}';
    await writeFile(legacy,old);
    await writeFile(current,retained);
    assert.deepEqual(await adapter().readThreads(f.root),JSON.parse(retained));
    assert.equal(await readFile(current,'utf8'),retained);
    const archive=join(f.state,'legacy');
    const entries=await readdir(archive);
    assert.equal(entries.length,1);
    assert.equal(await readFile(join(archive,entries[0]!, 'laoban-threads.json'),'utf8'),old);
    await gone(legacy);
    await gone(join(f.legacy,'laoban-delivery.lock'));
    assert.deepEqual(await adapter().readThreads(f.root),JSON.parse(retained));
    assert.deepEqual(await readdir(archive),entries);
});
test('read-only empty state remains absent; writes and locks are worktree-local and ignored',async t=>{
    const f=await fixture(t),a=adapter();
    assert.equal(await a.readThreads(f.root),undefined);
    await gone(f.state);
    const location=await a.repository(f.root);
    await a.lock(f.root,async()=>{
        assert.ok((await lstat(join(f.state,'delivery.lock'))).isDirectory());
        await a.writeThreads(f.root,{version:1,threads:[]},location.gitDirectory);
        assert.equal(f.git('status','--porcelain'),'');
    },location.gitDirectory);
    await gone(join(f.state,'delivery.lock'));
    assert.equal(f.git('status','--porcelain'),'');
    assert.ok(!(await readdir(f.legacy)).some(name=>name.startsWith('laoban-')));
});
test('refuses redirected state directory without writing to the target or removing the legacy file',async t=>{
    const f=await fixture(t);
    const outside=join(f.root,'outside');
    await mkdir(outside);await mkdir(join(f.root,'.laoban'));
    await symlink(outside,f.state,'junction');
    const old=join(f.legacy,'laoban-threads.json');
    await writeFile(old,'{"version":1,"threads":[]}');
    await assert.rejects(adapter().readThreads(f.root),/Expected ordinary Laoban state directory/);
    assert.deepEqual(await readdir(outside),[]);
    assert.equal(await readFile(old,'utf8'),'{"version":1,"threads":[]}');
});

test('legacy lock is respected during migration; linked worktrees retain independent state',async t=>{
    const f=await fixture(t);
    await writeFile(join(f.root,'source.txt'),'tracked');
    f.git('add','source.txt');f.git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','initial');
    const linked=join(f.root,'..','linked'),a=adapter();
    f.git('worktree','add','-qb','linked',linked);
    const location=await a.repository(linked),lock=join(location.gitDirectory,'laoban-delivery.lock');
    const legacy=join(location.gitDirectory,'laoban-threads.json');
    await writeFile(legacy,'{"version":1,"threads":[{"id":"linked"}]}');
    await writeFile(join(f.legacy,'laoban-threads.json'),'{"version":1,"threads":[{"id":"main"}]}');
    await mkdir(lock);
    let completed=false;
    const pending=a.readThreads(linked,location.gitDirectory).then(value=>{completed=true;return value;});
    try{
        await new Promise<void>(resolve=>setTimeout(resolve,100));
        assert.equal(completed,false);
        assert.ok((await lstat(lock)).isDirectory());
        await gone(join(linked,'.laoban','state'));
    }finally{await rm(lock,{recursive:true});}
    assert.deepEqual(await pending,{version:1,threads:[{id:'linked'}]});
    assert.deepEqual(await a.readThreads(f.root),{version:1,threads:[{id:'main'}]});
    assert.equal(f.git('status','--porcelain'),'');
});
