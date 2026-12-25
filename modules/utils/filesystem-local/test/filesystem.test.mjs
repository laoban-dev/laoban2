import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, symlink, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const {readLocalDirectoryEntries, readLocalTextFile, readLocalBinaryFile, inspectLocalPath, createLocalRename}=require('../src');

test('native filesystem observations retain hidden names and distinguish missing paths', async t => {
    const root = await mkdtemp(join(tmpdir(),'laoban-fs-')); t.after(()=>rm(root,{recursive:true,force:true}));
    for (const d of ['.cache','src']) await mkdir(join(root,d));
    await writeFile(join(root,'.gitignore'),'*.log\n');
    await writeFile(join(root,'source.hs'),new Uint8Array([0,255]));
    assert.deepEqual(await readLocalDirectoryEntries(root),[{name:'.cache',kind:'directory'},{name:'.gitignore',kind:'file'},{name:'source.hs',kind:'file'},{name:'src',kind:'directory'}]);
    assert.equal(await inspectLocalPath(join(root,'absent')),undefined);
    assert.equal(await inspectLocalPath(join(root,'src')),'directory');
    assert.equal(await inspectLocalPath(join(root,'source.hs')),'file');
    assert.equal(await readLocalTextFile(join(root,'.gitignore')),'*.log\n');
    assert.deepEqual([...await readLocalBinaryFile(join(root,'source.hs'))],[0,255]);
});
test('native link classification does not follow links', async t => {
    const root = await mkdtemp(join(tmpdir(),'laoban-fs-')); t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'src'));
    try { await symlink(join(root,'src'),join(root,'linked'),'junction'); }
    catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code))return t.skip('Host does not permit links');throw e;}
    assert.equal(await inspectLocalPath(join(root,'linked')),'symlink');
    assert.deepEqual((await readLocalDirectoryEntries(root)).filter(x=>x.name==='linked'),[{name:'linked',kind:'symlink'}]);
});

test('Windows rename retries sharing violations only, preserves arguments and eventually succeeds',async()=>{
    const calls=[],waits=[],failures=['EPERM','EACCES','EBUSY'];
    const rename=createLocalRename('win32',async(from,to)=>{
        calls.push([from,to]);
        if(failures.length)throw Object.assign(Error('locked'),{code:failures.shift()});
    },async ms=>{waits.push(ms);});
    await rename('source','destination');
    assert.deepEqual(calls,Array(4).fill(['source','destination']));
    assert.deepEqual(waits,[25,50,100]);
});
test('Windows rename is bounded and propagates the actual final error; permanent and non-Windows errors never retry',async()=>{
    for(const [platform,code,n] of [['win32','EPERM',7],['win32','ENOENT',1],['win32','EXDEV',1],['linux','EPERM',1],['darwin','EBUSY',1]]){
        const waits=[],failures=[];
        const rename=createLocalRename(platform,async()=>{
            const error=Object.assign(Error('failure '+failures.length),{code});failures.push(error);throw error;
        },async ms=>{waits.push(ms);});
        await assert.rejects(rename('a','b'),e=>e===failures.at(-1));
        assert.equal(failures.length,n);
        assert.deepEqual(waits,n===7?[25,50,100,200,400,400]:[]);
    }
});

test('canonical path identity retains platform-specific case semantics',()=>{
    const {localPathIdentity,localFileAccess}=require('../src');
    const path='C:/Repo/Root.yaml',expected=process.platform==='win32'?path.toLowerCase():path;
    assert.equal(localPathIdentity(path),expected);
    assert.equal(localFileAccess.pathIdentity(path),expected);
});

test('native path port supplies host semantics and is shared by file access',()=>{
    const {nativePathOperations:paths,localFileAccess}=require('../src');
    const native=require('node:path');
    assert.equal(localFileAccess.paths,paths);
    for(const method of ['dirname','join','relative','resolve','isAbsolute','basename','normalize','extname'])
        assert.equal(paths[method],native[method],method);
    assert.equal(paths.sep,native.sep);
    for(const path of ['C:\\file','C:file','\\\\server\\share','/file','file'])
        assert.equal(paths.windowsIsAbsolute(path),native.win32.isAbsolute(path),path);
});
