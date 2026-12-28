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
test('legacy files and locks are ignored, even when corrupt; all records use local state',async t=>{
    const f=await fixture(t),a=adapter(),b=adapter(),location=await a.repository(f.root);
    const names=['laoban-threads.json','laoban-patch-ids.json','laoban-delivery.json','laoban-check-'+revision+'.json','laoban-check-'+other+'.json'];
    for(const name of names)await writeFile(join(f.legacy,name),'not JSON');
    await mkdir(join(f.legacy,'laoban-delivery.lock'));
    assert.deepEqual(await Promise.all([a.readThreads(f.root,location.gitDirectory),b.readPatchIds(f.root,location.gitDirectory),a.readReceipt(f.root),a.verificationState(f.root,revision)]),[undefined,undefined,undefined,undefined]);
    await gone(f.state);
    await a.lock(f.root,async()=>{
        await a.writeThreads(f.root,{version:1,threads:[]});
        await a.writePatchIds(f.root,{version:1,next:202});
        await a.writeReceipt(f.root,{version:1,path:'pending.zip'});
        await a.recordCheck(f.root,revision,'failed');
        await a.recordCheck(f.root,other,'pending');
    });
    assert.deepEqual(await b.readThreads(f.root),{version:1,threads:[]});
    assert.deepEqual(await b.readPatchIds(f.root),{version:1,next:202});
    assert.deepEqual(await b.readReceipt(f.root),{version:1,path:'pending.zip'});
    assert.equal(await b.verificationState(f.root,revision),'failed');
    assert.equal(await b.verificationState(f.root,other),'pending');
    await a.clearReceipt(f.root);
    assert.equal(await b.readReceipt(f.root),undefined);
    for(const name of names)assert.equal(await readFile(join(f.legacy,name),'utf8'),'not JSON');
    assert.ok((await lstat(join(f.legacy,'laoban-delivery.lock'))).isDirectory());
    assert.deepEqual((await readdir(f.legacy)).filter(n=>n.startsWith('laoban-')).sort(),[...names,'laoban-delivery.lock'].sort());
    assert.equal(f.git('status','--porcelain'),'');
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

test('linked worktrees retain independent local state',async t=>{
    const f=await fixture(t);
    await writeFile(join(f.root,'source.txt'),'tracked');
    f.git('add','source.txt');f.git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','initial');
    const linked=join(f.root,'..','linked'),a=adapter();
    f.git('worktree','add','-qb','linked',linked);
    const location=await a.repository(linked);
    await a.writeThreads(f.root,{version:1,threads:[{id:'main'}]});
    await a.writeThreads(linked,{version:1,threads:[{id:'linked'}]},location.gitDirectory);
    assert.deepEqual(await a.readThreads(linked),{version:1,threads:[{id:'linked'}]});
    assert.deepEqual(await a.readThreads(f.root),{version:1,threads:[{id:'main'}]});
    for(const dir of [f.legacy,location.gitDirectory])assert.ok(!(await readdir(dir)).some(n=>n.startsWith('laoban-')));
    assert.equal(f.git('status','--porcelain'),'');
});
