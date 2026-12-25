import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';

const {nativeDeliveryAccess,gitProjectRoot}=createRequire(import.meta.url)('../src/index');
const access=nativeDeliveryAccess(gitProjectRoot);
const base='header\nfirst\nseparator\nsecond\nfooter\n';
const changeFirst=base.replace('first','incoming first');
const changeSecond=base.replace('second','concurrent second');
const combined=changeFirst.replace('second','concurrent second');
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-merge-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:['ignore','pipe','pipe']});
    const text=(...args)=>git(...args).toString().trim();
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
    git('config','commit.gpgsign','false');git('config','core.autocrlf','false');
    const write=(name,bytes)=>writeFile(join(root,name),bytes);
    const read=name=>readFile(join(root,name));
    const commit=(message='fixture')=>{git('add','-A');git('commit','-qm',message);return text('rev-parse','HEAD');};
    const patch=async(changes)=>{
        for(const [name,value] of Object.entries(changes))await write(name,value);
        git('add','-A');
        const bytes=git('diff','--cached','--binary','--full-index');git('restore','--source=HEAD','--staged','--worktree','--','.');
        return bytes;
    };
    const unchanged=async(revision,index)=>{
        assert.equal(text('rev-parse','HEAD'),revision);
        assert.equal(text('status','--porcelain'),'');
        assert.deepEqual(await read('.git/index'),index);
        assert.deepEqual((await readdir(join(root,'.git'))).filter(n=>n.startsWith('laoban-merge-')),[]);
        assert.equal(text('ls-files','--unmerged'),'');
    };
    return {root,git,text,write,read,commit,patch,unchanged};
}
test('three-way merges nearby independent edits and preserves binary data and added files',async t=>{
    const f=await fixture(t);await f.write('source file.txt',base);await f.write('binary.dat',Buffer.from([0,1,2,255]));f.commit();
    const newBinary=Buffer.from([0,3,255,9,0]);
    const patch=await f.patch({'source file.txt':changeFirst,'binary.dat':newBinary,'new.txt':'created\n'});
    await f.write('source file.txt',changeSecond);await f.write('unrelated.txt','concurrent\n');const revision=f.commit();
    assert.ok(await access.applyCheck(f.root,patch));
    const index=await f.read('.git/index');
    const merged=await access.mergePatch(f.root,revision,patch);
    assert.equal(merged.kind,'merged',JSON.stringify(merged));
    await f.unchanged(revision,index);
    assert.equal((await f.read('source file.txt')).toString(),changeSecond);
    await access.apply(f.root,merged.patch);
    assert.equal(await access.tree(f.root),merged.tree);
    assert.equal((await f.read('source file.txt')).toString(),combined);
    assert.deepEqual(await f.read('binary.dat'),newBinary);
    assert.equal((await f.read('new.txt')).toString(),'created\n');
    assert.equal((await f.read('unrelated.txt')).toString(),'concurrent\n');
});
test('genuine conflicts identify every unmerged path and leave real index and files untouched',async t=>{
    const f=await fixture(t);
    await f.write('a space.txt',base);await f.write('b.txt',base);await f.write('clean.txt',base);f.commit();
    const patch=await f.patch({'a space.txt':changeFirst,'b.txt':changeFirst,'clean.txt':changeFirst});
    const conflicting=base.replace('first','different first');
    await f.write('a space.txt',conflicting);await f.write('b.txt',conflicting);const revision=f.commit();
    const index=await f.read('.git/index');
    const merged=await access.mergePatch(f.root,revision,patch);
    assert.equal(merged.kind,'failed');assert.deepEqual(merged.conflicts,['a space.txt','b.txt']);
    await f.unchanged(revision,index);
    assert.equal((await f.read('a space.txt')).toString(),conflicting);
    assert.equal((await f.read('clean.txt')).toString(),base);
});
test('missing blob is diagnosed without conflict markers or false success',async t=>{
    const f=await fixture(t);await f.write('source.txt',base);f.commit();
    const patch=await f.patch({'source.txt':changeFirst});
    // Simulate a review snapshot whose old blob is not in this repository.
    const unavailable=Buffer.from(patch.toString().replace(/^index [0-9a-f]+\.\./m,'index '+'a'.repeat(40)+'..'));
    await f.write('source.txt',changeSecond);const revision=f.commit();
    const index=await f.read('.git/index');
    const merged=await access.mergePatch(f.root,revision,unavailable);
    assert.equal(merged.kind,'failed');assert.deepEqual(merged.conflicts,[]);
    assert.match(merged.problem,/repository lacks|necessary blob|patch does not apply/i);
    await f.unchanged(revision,index);
});
test('three-way detects an already present change without an empty staged commit',async t=>{
    const f=await fixture(t);await f.write('source.txt',base);f.commit();
    const patch=await f.patch({'source.txt':changeFirst});
    await f.write('source.txt',combined);const revision=f.commit();const index=await f.read('.git/index');
    assert.ok(await access.applyCheck(f.root,patch));
    const merged=await access.mergePatch(f.root,revision,patch);
    assert.equal(merged.kind,'unchanged');await f.unchanged(revision,index);
});
test('simultaneous probes use different indexes and do not change live index',async t=>{
    const f=await fixture(t);await f.write('source.txt',base);f.commit();
    const patch=await f.patch({'source.txt':changeFirst});
    await f.write('source.txt',changeSecond);const revision=f.commit();const index=await f.read('.git/index');
    const results=await Promise.all(Array.from({length:5},()=>access.mergePatch(f.root,revision,patch)));
    assert.ok(results.every(r=>r.kind==='merged'&&r.tree===results[0].tree));
    await f.unchanged(revision,index);
});
test('merged delta preserves deletion, rename and a file without final newline',async t=>{
    const f=await fixture(t);
    await f.write('a.txt',base);await f.write('delete.txt','obsolete');await f.write('old.txt','unchanged rename contents');f.commit();
    await f.write('a.txt',changeFirst);await rm(join(f.root,'delete.txt'));
    f.git('mv','old.txt','new name.txt');
    f.git('add','-A');const patch=f.git('diff','--cached','--binary','--full-index');
    f.git('restore','--source=HEAD','--staged','--worktree','--','.');
    await f.write('a.txt',changeSecond);const revision=f.commit();
    // Force an unusual display diff config; generated merge deltas still have context.
    f.git('config','diff.context','0');
    const index=await f.read('.git/index');const merged=await access.mergePatch(f.root,revision,patch);
    assert.equal(merged.kind,'merged',JSON.stringify(merged));await f.unchanged(revision,index);
    await access.apply(f.root,merged.patch);assert.equal(await access.tree(f.root),merged.tree);
    assert.equal((await f.read('a.txt')).toString(),combined);
    assert.equal((await f.read('new name.txt')).toString(),'unchanged rename contents');
    await assert.rejects(f.read('delete.txt'),{code:'ENOENT'});await assert.rejects(f.read('old.txt'),{code:'ENOENT'});
});
