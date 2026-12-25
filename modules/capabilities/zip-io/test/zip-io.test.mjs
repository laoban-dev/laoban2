import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm, utimes, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname, basename} from 'node:path';
import {unzipSync} from 'fflate';
const {createProjectZip}=require('@laoban/zip');

const {localFiles, zipWriter, memberParts,nextArchiveName}=require('../src/index');

const fixed = new Date('2026-01-01T00:00:00Z');
test('real ZIP from nested directory: exact selected bytes, numbered naming, timestamp, and next day',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-zip-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const files={'tracked.hs':'working tree version','modules/a/new source.hs':'nested source','fixtures/input.zip':'selected archive fixture','unselected.txt':'not selected'};
    for(const [p,v] of Object.entries(files)){const f=join(root,p);await mkdir(dirname(f),{recursive:true});await writeFile(f,v);await utimes(f,fixed,fixed);}
    const selected=['tracked.hs','modules/a/new source.hs','fixtures/input.zip'];
    const findRoot=async directory=>{assert.ok(directory===root||directory===join(root,'modules/a'));return root;};
    const source=localFiles(async rootArg=>{assert.equal(root,rootArg);return selected;});
    const prefix='review-'+basename(root)+'-2026-01-01-';
    const first=await createProjectZip(findRoot,source,zipWriter(()=>fixed),join(root,'modules/a'));
    const second=await createProjectZip(findRoot,source,zipWriter(()=>fixed),root);
    assert.equal(basename(first),prefix+'001.zip');assert.equal(basename(second),prefix+'002.zip');
    const raw=await readFile(second), archive=unzipSync(raw);
    assert.deepEqual(Object.keys(archive).sort(),[...selected].sort());
    for(const file of selected)assert.equal(Buffer.from(archive[file]).toString(),files[file]);
    // First local file header stores DOS time/date; compare in the host's local time.
    const expected=(fixed.getFullYear()-1980)<<9 | (fixed.getMonth()+1)<<5 | fixed.getDate();
    assert.equal(raw.readUInt16LE(12),expected);
    await rm(first);await writeFile(join(root,prefix+'manual.zip'),'not numbered');await writeFile(join(root,'review-'+basename(root)+'-2025-12-31-999.zip'),'older');
    assert.equal(basename(await createProjectZip(findRoot,source,zipWriter(()=>fixed),root)),prefix+'003.zip');
    assert.equal(basename(await createProjectZip(findRoot,source,zipWriter(()=>new Date('2026-01-02T00:00:00Z')),root)),'review-'+basename(root)+'-2026-01-02-001.zip');
});
test('portable archive paths reject Windows, traversal, alternate stream and ambiguous members',()=>{
    for(const p of ['../secret','/root','C:/root','C:relative','a\\b','a/../b','a//b','a/./b','a:stream',''])assert.throws(()=>memberParts(p),/Unsafe/);
    assert.deepEqual(memberParts('modules/a/new source.hs'),['modules','a','new source.hs']);
    assert.equal(nextArchiveName('review-', ['review-009.zip','review-manual.zip','review-010.zip']), 'review-011.zip');
});
test('duplicate names and missing selected files do not publish; empty archive is valid',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-zip-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const writer=zipWriter(()=>fixed), member={path:'x',bytes:new Uint8Array([1]),modifiedAt:fixed};
    await assert.rejects(writer(root,[member,member]),/Duplicate/);
    await assert.rejects(localFiles(async()=>[]).readFileContent(root,'missing'),/ENOENT/);
    assert.deepEqual(await readdir(root),[]);
    const path=await writer(root,[]);
    assert.deepEqual(Object.keys(unzipSync(await readFile(path))),[]);
});

test('reusable archive bytes round trip; reader rejects truncated data, expansion limits and unsafe names',async()=>{
    const {encodeArchive,decodeArchive}=require('../src/index');
    const files=[{path:'a/file.txt',bytes:Buffer.from('hello'),modifiedAt:new Date(2000,0,1)},
        {path:'binary',bytes:new Uint8Array([0,255,1]),modifiedAt:new Date(2000,0,1)}];
    const archive=await encodeArchive(files),decoded=decodeArchive(archive);
    assert.deepEqual(decoded.map(f=>[f.path,[...f.bytes]]),files.map(f=>[f.path,[...f.bytes]]));
    assert.throws(()=>decodeArchive(archive,1),/size limit/);
    assert.throws(()=>decodeArchive(archive.subarray(0,10)),/Invalid ZIP/);
    const {zipSync}=await import('fflate');
    assert.throws(()=>decodeArchive(zipSync({'../escape':new Uint8Array([1])})),/Unsafe archive/);
});


test('metadata-only probe recognises exact root members, not directory or nested matches',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-probe-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const {archiveContainsMember}=require('../src/index');const {zipSync}=await import('fflate');
    const path=join(root,'probe.zip');
    for(const [entries,expected] of [[{'change.yaml':new Uint8Array([1]),'modules/':new Uint8Array()},true],[{'nested/change.yaml':new Uint8Array([1]),'modules/':new Uint8Array()},false],[{'change.yaml/':new Uint8Array()},false],[{'README.md':new Uint8Array()},false]]){
        await writeFile(path,zipSync(entries));assert.equal(await archiveContainsMember(path,'change.yaml'),expected);
    }
    await writeFile(path,'bad ZIP');assert.equal(await archiveContainsMember(path,'change.yaml'),false);
    await rm(path);assert.equal(await archiveContainsMember(path,'change.yaml'),false);
});
