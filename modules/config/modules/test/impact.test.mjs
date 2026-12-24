import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {mkdtemp,mkdir,writeFile,rm,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
const require=createRequire(import.meta.url);
const {moduleImpact,parseModule,ownedModules}=require('../src/index');
const {localGitChanges}=require('../src/local');
const {valueOrThrow:ok}=require('@laoban/errors');
const root=resolve('fixture');
const identity={name:'fixture',description:null,directory:root};
const module=(name,links=[],devLinks=[],peerLinks=[],dir=name)=>ok(parseModule(dir+'/module.laoban.yaml',{name,links,devLinks,peerLinks}));
const members=ownedModules(root,identity,[
    module('base'),module('changed',['base']),module('consumer',[],['changed']),
    module('other',['base']),module('peer',[],[],['changed']),module('nested',[],[],[],'changed/nested')
]);
const impact=(...paths)=>ok(moduleImpact(root,members,{kind:'paths',baseline:'working-tree',paths}));
test('ripple follows links and devLinks downstream only; excludes unchanged prerequisites, unrelated consumers and peer links',()=>{
    assert.deepEqual(impact('changed/src/a.ts'),{changed:['changed'],affected:['changed','consumer'],reason:'working-tree'});
    assert.deepEqual(impact('base/src/a.ts').affected,['base','changed','consumer','other']);
    assert.deepEqual(impact('consumer/src/a.ts').affected,['consumer']);
    assert.deepEqual(impact('changed/nested/a.ts').affected,['nested']);
    assert.deepEqual(impact().affected,[]);
    assert.deepEqual(impact('changed/src/a.ts','other/a.ts','changed/src/a.ts').affected,['changed','consumer','other']);
});
test('shared, removed, unowned or prefix-neighbour inputs conservatively validate all',()=>{
    for(const file of ['.laoban/anything.yaml','pnpm-lock.yaml','tsconfig.json','deleted/module.laoban.yaml','changedish/a.ts','../outside']){
        const result=impact(file);
        assert.equal(result.affected.length,members.length,file);
        assert.equal(result.fullValidation,true,file);
        assert.deepEqual(result.changed,[],file);
    }
    assert.equal(impact('.laoban/anything.yaml').reason,'Shared input: .laoban/anything.yaml');
    assert.equal(impact('deleted/module.laoban.yaml').reason,'Removed module marker: deleted/module.laoban.yaml');
    const unknown=ok(moduleImpact(root,members,{kind:'all',reason:'no baseline'}));
    assert.equal(unknown.affected.length,members.length);
    assert.equal(unknown.fullValidation,true);
    assert.equal(unknown.changed,null);
    for(const paths of [['.laoban/config.yaml','changed/src/a.ts'],['changed/src/a.ts','.laoban/config.yaml']]){
        const result=impact(...paths);
        assert.deepEqual(result.changed,['changed']);
        assert.equal(result.affected.length,members.length);
    }
});
test('cycles terminate; union and idempotence of impact selection',()=>{
    const cyclic=ownedModules(root,identity,[module('a',['b']),module('b',['a']),module('c',['b']),module('d')]);
    const run=paths=>ok(moduleImpact(root,cyclic,{kind:'paths',baseline:'last-commit',paths})).affected;
    assert.deepEqual(run(['a/x']),['a','b','c']);
    for(const a of ['a/x','b/x','c/x','d/x'])for(const b of ['a/x','b/x','c/x','d/x']){
        assert.deepEqual(run([a,b]),[...new Set([...run([a]),...run([b])])].sort());
        assert.deepEqual(run([a,a]),run([a]));
    }
});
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
    const {localGitSnapshot,isGitSnapshot}=require('../src/local');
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
