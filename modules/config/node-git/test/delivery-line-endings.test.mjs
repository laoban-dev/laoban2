import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';

const {nativeDeliveryAccess,gitProjectRoot}=createRequire(import.meta.url)('../src/index');
const access=nativeDeliveryAccess(gitProjectRoot);
async function fixture(t){
    const dir=await mkdtemp(join(tmpdir(),'laoban-eol-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const root=join(dir,'repo');await mkdir(root);
    const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:['ignore','pipe','pipe']});
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
    git('config','commit.gpgsign','false');git('config','core.autocrlf','false');
    const write=(name,bytes)=>writeFile(join(root,name),bytes);
    const read=name=>readFile(join(root,name));
    const commit=()=>{git('add','-A');git('commit','-qm','fixture');};
    const patch=async(changes)=>{
        for(const [name,value] of Object.entries(changes))await write(name,value);
        const bytes=git('diff','--binary','--full-index');git('restore','--','.');return bytes;
    };
    const strict=async bytes=>{
        const file=join(dir,'original.patch');await writeFile(file,bytes);
        git('apply','--check','--index','--',file);
    };
    return {root,git,write,read,commit,patch,strict};
}
const lines=(ending,word)=>['alpha',word,'omega',''].join(ending);

for(const [source,target] of [['\r\n','\n'],['\n','\r\n']]){
    test('delivery adapts '+JSON.stringify(source)+' patch hunks to '+JSON.stringify(target)+' without mixing endings',async t=>{
        const f=await fixture(t);
        await f.write('a.txt',lines(source,'before'));f.commit();
        const patch=await f.patch({'a.txt':lines(source,'after')});
        await f.write('a.txt',lines(target,'before'));f.commit();
        await assert.rejects(f.strict(patch));
        assert.equal(await access.applyCheck(f.root,patch),null);
        assert.equal(f.git('status','--porcelain').toString(),'');
        assert.equal((await f.read('a.txt')).toString(),lines(target,'before'));
        await access.apply(f.root,patch);
        assert.equal((await f.read('a.txt')).toString(),lines(target,'after'));
        assert.equal(f.git('show',':a.txt').toString(),lines(target,'after'));
        assert.equal(f.git('status','--porcelain').toString(),'M  a.txt\n');
        assert.equal(await access.applyCheck(f.root,patch,true),null);
    });
}

test('delivery adapts each text file separately and preserves binary and final non-newline data',async t=>{
    const f=await fixture(t);
    const binaryBefore=Buffer.from([0,1,2,255,128,10,13]);
    const binaryAfter=Buffer.from([0,3,4,253,129,13,10]);
    const tail=ending=>'context'+ending+'naïve'+ending+'tail\r';
    const changedTail=ending=>'context'+ending+'雪'+ending+'tail\r';
    await f.write('a.txt',lines('\r\n','before'));
    await f.write('b.txt',lines('\n','before'));
    await f.write('c.txt',tail('\r\n'));
    await f.write('image.bin',binaryBefore);
    f.commit();
    const patch=await f.patch({'a.txt':lines('\r\n','after'),'b.txt':lines('\n','after'),'c.txt':changedTail('\r\n'),'image.bin':binaryAfter});
    await f.write('a.txt',lines('\n','before'));
    await f.write('b.txt',lines('\r\n','before'));
    await f.write('c.txt',tail('\n'));
    f.commit();
    assert.equal(await access.applyCheck(f.root,patch),null);
    assert.equal(f.git('status','--porcelain').toString(),'');
    await access.apply(f.root,patch);
    assert.equal((await f.read('a.txt')).toString(),lines('\n','after'));
    assert.equal((await f.read('b.txt')).toString(),lines('\r\n','after'));
    assert.equal((await f.read('c.txt')).toString(),changedTail('\n'));
    assert.deepEqual(await f.read('image.bin'),binaryAfter);
    assert.equal(await access.applyCheck(f.root,patch,true),null);
});

test('genuine and space-only conflicts are refused without touching the index or working tree',async t=>{
    const f=await fixture(t);
    await f.write('a.txt',lines('\r\n','before'));
    await f.write('b.txt','a b\r\nbefore\r\nomega\r\n');
    f.commit();
    const patch=await f.patch({'a.txt':lines('\r\n','after'),'b.txt':'a b\r\nafter\r\nomega\r\n'});
    f.git('config','apply.ignoreWhitespace','change'); // even user config must not weaken the check
    await f.write('a.txt',lines('\n','before'));
    for(const conflict of ['a b\nintervening\nomega\n','a  b\nbefore\nomega\n']){
        await f.write('b.txt',conflict);f.commit();
        const before=await access.tree(f.root);
        assert.match(await access.applyCheck(f.root,patch),/patch does not apply/);
        await assert.rejects(access.apply(f.root,patch),/patch does not apply/);
        assert.equal(await access.tree(f.root),before);
        assert.equal(f.git('status','--porcelain').toString(),'');
        assert.equal((await f.read('a.txt')).toString(),lines('\n','before'));
        assert.equal((await f.read('b.txt')).toString(),conflict);
    }
});

test('strict application preserves an intentional mixed-ending edit without fallback',async t=>{
    const f=await fixture(t);
    await f.write('a.txt',lines('\n','before'));f.commit();
    const desired='alpha\nafter  \r\nomega\n';
    const patch=await f.patch({'a.txt':desired});await f.strict(patch);
    f.git('config','apply.whitespace','fix'); // preserve deliberately supplied whitespace
    assert.equal(await access.applyCheck(f.root,patch),null);
    await access.apply(f.root,patch);
    assert.equal((await f.read('a.txt')).toString(),desired);
});

test('line-ending policy normalises new text despite autocrlf and preserves binary bytes',async t=>{
    const f=await fixture(t);
    f.git('config','core.autocrlf','true');
    const policy=await readFile(new URL('../../../../.gitattributes',import.meta.url));
    await f.write('.gitattributes',policy);
    await f.write('a.txt',lines('\r\n','before'));
    const binary=Buffer.from([0,13,10,255]);await f.write('image.bin',binary);
    f.commit();
    assert.equal(f.git('show','HEAD:a.txt').toString(),lines('\n','before'));
    assert.deepEqual(f.git('show','HEAD:image.bin'),binary);
    await rm(join(f.root,'a.txt'));await rm(join(f.root,'image.bin'));
    f.git('checkout-index','-u','--force','--all');
    assert.equal((await f.read('a.txt')).toString(),lines('\n','before'));
    assert.deepEqual(await f.read('image.bin'),binary);
});

test('policy can be adopted before separately renormalising previously committed CRLF text',async t=>{
    const f=await fixture(t);
    await f.write('a.txt',lines('\r\n','before'));f.commit();
    const policy=await readFile(new URL('../../../../.gitattributes',import.meta.url));
    await f.write('.gitattributes',policy);f.commit();
    assert.equal(f.git('status','--porcelain').toString(),'');
    assert.equal(f.git('show','HEAD:a.txt').toString(),lines('\r\n','before'));
    f.git('add','--renormalize','.');
    assert.equal(f.git('show',':a.txt').toString(),lines('\n','before'));
    assert.equal(f.git('status','--porcelain').toString(),'M  a.txt\n');
});

test('delivery handles a CRLF patch against an LF index with a CRLF checkout',async t=>{
    const f=await fixture(t);
    await f.write('a.txt',lines('\r\n','before'));f.commit();
    const patch=await f.patch({'a.txt':lines('\r\n','after')});
    await f.write('a.txt',lines('\n','before'));f.commit();
    f.git('config','core.autocrlf','true');
    await rm(join(f.root,'a.txt'));f.git('checkout-index','-u','--force','--all');
    assert.equal((await f.read('a.txt')).toString(),lines('\r\n','before'));
    assert.equal(f.git('show','HEAD:a.txt').toString(),lines('\n','before'));
    assert.equal(f.git('status','--porcelain').toString(),'');
    assert.equal(await access.applyCheck(f.root,patch),null);
    assert.equal(f.git('status','--porcelain').toString(),'');
    await access.apply(f.root,patch);
    assert.equal(f.git('show',':a.txt').toString(),lines('\n','after'));
    assert.equal((await f.read('a.txt')).toString(),lines('\r\n','after'));
});
