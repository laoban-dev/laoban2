import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {mkdtemp,mkdir,writeFile,rm,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
const require=createRequire(import.meta.url);
const {localGitChanges,localGitSnapshot,gitProjectRoot}=require('../src/index');
const {isGitSnapshot}=require('@laoban/module-discovery');
test('Git adapter: absent/unborn/first baseline, clean commit, staged/unstaged/untracked, ignored files, rename endpoints and nested cwd',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'laoban-impact-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const git=(...args)=>execFileSync('git',['-C',dir,...args],{stdio:'pipe'});
    const write=(name,content)=>writeFile(join(dir,name),content);
    assert.equal((await localGitChanges(dir)).kind,'all');
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');
    assert.equal((await localGitChanges(dir)).kind,'all');
    await mkdir(join(dir,'sub'));
    await write('.gitignore','ignored\n');await write('sub/a.txt','a');await write('old.txt','old');
    git('add','.');git('commit','-qm','first');
    assert.equal((await localGitChanges(dir)).kind,'all');
    await write('sub/a.txt','b');git('add','.');git('commit','-qm','second');
    assert.deepEqual(await localGitChanges(dir),{kind:'paths',baseline:'last-commit',paths:['sub/a.txt']});
    assert.deepEqual(await localGitChanges(join(dir,'sub')),{kind:'paths',baseline:'last-commit',paths:['a.txt']});
    await write('sub/a.txt','c');git('add','sub/a.txt');await write('sub/a.txt','b');
    assert.deepEqual(await localGitChanges(dir),{kind:'paths',baseline:'working-tree',paths:['sub/a.txt']});
    await rename(join(dir,'old.txt'),join(dir,'new name.txt'));git('add','-A');
    await write('sub/a.txt','d');await write('untracked space.txt','u');await write('ignored','i');
    assert.deepEqual(await localGitChanges(dir),{kind:'paths',baseline:'working-tree',paths:['new name.txt','old.txt','sub/a.txt','untracked space.txt']});
    assert.deepEqual(await localGitChanges(join(dir,'sub')),{kind:'paths',baseline:'working-tree',paths:['a.txt']});
});

test('session Git snapshot is independent of make: unborn, full commit message, repository paths, staged/unstaged/untracked and clean',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'laoban-git-session-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const git=(...args)=>execFileSync('git',['-C',dir,...args],{stdio:'pipe',encoding:'utf8'});
    const write=(name,content)=>writeFile(join(dir,name),content);
    assert.equal((await localGitSnapshot(dir)).kind,'unavailable');
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');
    assert.deepEqual(await localGitSnapshot(dir),{kind:'repository',commitSha:null,commitMessage:null,dirty:false,changedFiles:[]});
    await mkdir(join(dir,'sub'));
    await write('.gitignore','ignored\n');await write('sub/a.txt','a');await write('old.txt','old');await write('delete.txt','delete');
    const unborn=await localGitSnapshot(dir);
    assert.equal(unborn.commitSha,null);assert.equal(unborn.dirty,true);
    assert.deepEqual(unborn.changedFiles,['.gitignore','delete.txt','old.txt','sub/a.txt']);
    git('add','.');git('commit','-qm','First subject','-m','Body with Unicode: £ and 雪.\nSecond line.');
    const sha=git('rev-parse','HEAD').trim(),message=git('show','--no-patch','--format=format:%B','HEAD');
    const clean={kind:'repository',commitSha:sha,commitMessage:message,dirty:false,changedFiles:[]};
    assert.deepEqual(await localGitSnapshot(dir),clean);
    assert.equal(isGitSnapshot(clean),true);
    assert.equal(isGitSnapshot({...clean,dirty:true}),false);
    assert.equal(isGitSnapshot({...clean,commitSha:'bad'}),false);
    assert.equal(isGitSnapshot({kind:'unavailable',reason:'Git unavailable'}),true);
    await write('sub/a.txt','staged');git('add','sub/a.txt');await write('sub/a.txt','a');
    await rename(join(dir,'old.txt'),join(dir,'new name.txt'));git('add','-A');
    await rm(join(dir,'delete.txt'));await write('sub/a.txt','unstaged');
    await write('staged.txt','new');git('add','staged.txt');
    const unusual=process.platform==='win32'?'untracked £.txt':'untracked \n£.txt';
    await write(unusual,'new');await write('ignored','i');
    const expected={...clean,dirty:true,changedFiles:['delete.txt','new name.txt','old.txt','staged.txt','sub/a.txt',unusual].sort()};
    assert.deepEqual(await localGitSnapshot(dir),expected);
    assert.deepEqual(await localGitSnapshot(join(dir,'sub')),expected);
    git('add','-A');git('commit','-qm','Second');
    const second=await localGitSnapshot(dir);
    assert.equal(second.dirty,false);assert.deepEqual(second.changedFiles,[]);
    assert.notEqual(second.commitSha,sha);
    assert.equal((await localGitChanges(dir)).baseline,'last-commit');
});

// The same Git adapter serves ZIP's repository-root port and make/session acquisition.
test('repository root is canonical for nested paths and fails outside a repository',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'laoban-git-root-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    await assert.rejects(gitProjectRoot(dir));
    execFileSync('git',['init','-q',dir],{stdio:'pipe'});
    const nested=join(dir,'nested','space name');await mkdir(nested,{recursive:true});
    const {realpath}=await import('node:fs/promises');
    assert.equal(await gitProjectRoot(dir),await realpath(dir));
    assert.equal(await gitProjectRoot(nested),await realpath(dir));
    assert.equal((await localGitSnapshot(nested)).kind,'repository');
});


test('delivery listing ranks all ZIP names across metadata batches and ignores non-files',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'laoban-downloads-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const {utimes}=await import('node:fs/promises');
    const {nativeDeliveryAccess}=require('../src/index');
    const access=nativeDeliveryAccess(gitProjectRoot);
    for(let i=0;i<70;i++){
        const file=join(dir,'delivery-'+String(i).padStart(2,'0')+'.zip');await writeFile(file,'fixture');await utimes(file,i+1,i+1);
    }
    const tie=join(dir,'alpha.ZIP');await writeFile(tie,'fixture');await utimes(tie,70,70);
    await mkdir(join(dir,'directory.zip'));await writeFile(join(dir,'latest.patch'),'fixture');
    assert.deepEqual(await access.list(dir,4),[tie,...[69,68,67].map(i=>join(dir,'delivery-'+i+'.zip'))]);
    assert.deepEqual(await access.list(join(dir,'missing'),20),[]);
});
