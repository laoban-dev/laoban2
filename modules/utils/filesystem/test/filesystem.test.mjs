import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, symlink, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const {readLocalDirectoryEntries, readLocalTextFile, readLocalBinaryFile, inspectLocalPath}=require('../src/local');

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

test('numbered names retain ZIP semantics, ignore unrelated suffixes, preserve order invariance and do not wrap',()=>{
    const {nextSequenceNumber}=require('../src');
    const names=['date-001.zip','date-009.zip','date-1000.zip','date-999-other','yesterday-9000.zip','date-999x.zip','date-.zip'];
    assert.equal(nextSequenceNumber('date-',names,/^\.zip$/),'1001');
    assert.equal(nextSequenceNumber('date-',[...names].reverse(),/^\.zip$/),'1001');
    assert.equal(nextSequenceNumber('date-',names,/^-[a-z]+$/),'1000');
    assert.equal(nextSequenceNumber('new-',names,/^\.zip$/),'001');
    assert.equal(nextSequenceNumber('date-',['date-999999999999999999999.zip'],/^\.zip$/),'1000000000000000000000');
});
test('exclusive lock releases after failure, serialises contenders and times out without stealing another lock',async t=>{
    const {withLocalFileLock}=require('../src/local');
    const root=await mkdtemp(join(tmpdir(),'laoban-lock-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const path=join(root,'lock');let active=0,maximum=0;
    await assert.rejects(withLocalFileLock(path,async()=>{throw Error('failed work');}),/failed work/);
    assert.equal(await inspectLocalPath(path),undefined);
    await Promise.all(Array.from({length:10},()=>withLocalFileLock(path,async()=>{
        maximum=Math.max(maximum,++active);await new Promise(r=>setTimeout(r,3));active--;
    })));
    assert.equal(maximum,1);assert.equal(await inspectLocalPath(path),undefined);
    await writeFile(path,'held');
    await assert.rejects(withLocalFileLock(path,async()=>assert.fail('must not enter'),25),/Timed out waiting for lock/);
    assert.equal(await readLocalTextFile(path),'held');
});
