import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {batchBlobResponses,parseBatchHeader,withGitBlobReader} from '../src/git-blob-reader';
import type {ReadGitBlob} from '../src/git-blob-reader';
import {withGitRevisionFiles,gitRevisionFiles} from '../src/impact-source';

const oid='1'.repeat(40),other='2'.repeat(64);
const frame=(id:string,bytes:Uint8Array,type='blob')=>Buffer.concat([
    Buffer.from(id+' '+type+' '+bytes.length+'\n'),bytes,Buffer.from('\n')
]);
const chunks=async function*(...pieces:Uint8Array[]){yield* pieces;};

test('Git batch framing is byte-exact at every split boundary including empty blobs and SHA-256',async()=>{
    const binary=Buffer.from([0,10,13,255,128,0,10,65]),empty=Buffer.alloc(0);
    const stream=Buffer.concat([frame(oid,binary),frame(other,empty),frame(oid,binary)]);
    for(let split=0;split<=stream.length;split++){
        const reader=batchBlobResponses(chunks(stream.subarray(0,split),stream.subarray(split)));
        assert.deepEqual(await reader.read(oid),{bytes:new Uint8Array(binary)});
        assert.deepEqual(await reader.read(other),{bytes:new Uint8Array(0)});
        assert.deepEqual(await reader.read(oid),{bytes:new Uint8Array(binary)});
        await reader.end();
    }
    const byteChunks=batchBlobResponses(chunks(...Array.from(stream,byte=>Uint8Array.of(byte))));
    assert.deepEqual(await byteChunks.read(oid),{bytes:new Uint8Array(binary)});
    assert.deepEqual(await byteChunks.read(other),{bytes:new Uint8Array(0)});
    assert.deepEqual(await byteChunks.read(oid),{bytes:new Uint8Array(binary)});
    await byteChunks.end();
});

test('missing, oversized and wrong-type objects are independent errors with intact subsequent framing',async()=>{
    const reader=batchBlobResponses(chunks(Buffer.concat([
        Buffer.from(oid+' missing\n'),
        frame(oid,Buffer.from('oversized\n')),
        frame(other,Buffer.from('tree'),'tree'),
        frame(oid,Buffer.from('ok'))
    ])),4);
    assert.match((await reader.read(oid) as {error:string}).error,/Missing Git blob/);
    assert.match((await reader.read(oid) as {error:string}).error,/exceeds byte limit/);
    assert.match((await reader.read(other) as {error:string}).error,/Expected Git blob/);
    assert.deepEqual(await reader.read(oid),{bytes:new Uint8Array(Buffer.from('ok'))});
    await reader.end();
});

test('malformed identities, sizes, headers, payloads and extra output fail closed',async()=>{
    for(const bad of [oid+' blob -1',oid+' blob 9007199254740992',other+' blob 1',oid+' unexpected 1',oid+' ambiguous']){
        assert.throws(()=>parseBatchHeader(bad,oid),/Invalid Git batch/);
    }
    for(const [text,pattern] of [
        [oid+' blob 2',/Truncated Git batch header/],
        ['x'.repeat(129)+'\n',/header too long/],
        [oid+' blob 2\na',/Truncated Git batch object/],
        [oid+' blob 1\na!',/terminator/],
        [oid+' blob 1\na',/terminator/]
    ] as const){
        await assert.rejects(batchBlobResponses(chunks(Buffer.from(text))).read(oid),pattern);
    }
    const trailing=batchBlobResponses(chunks(frame(oid,Buffer.alloc(0)),Buffer.from('unexpected')));
    await trailing.read(oid);
    await assert.rejects(trailing.end(),/Unexpected trailing Git batch output/);
});

test('real scoped Git reads preserve bytes, reject bad requests, reread objects and close after success or consumer failure',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban Git blob £ '));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const git=(args:string[],input?:Uint8Array)=>execFileSync('git',['-C',root,...args],{input,encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']}).trim();
    git(['init','-q']);
    const binary=Buffer.from([0,255,13,10,128,65]);
    const id=git(['hash-object','-w','--stdin'],binary),empty=git(['hash-object','-w','--stdin'],Buffer.alloc(0));
    const absent='0'.repeat(id.length);
    let saved:ReadGitBlob|undefined;
    const result=await withGitBlobReader(root,async read=>{
        saved=read;
        const first=await read(id);assert.deepEqual(first,new Uint8Array(binary));first[0]=99;
        await assert.rejects(read(absent),/Missing Git blob/);
        await assert.rejects(read('HEAD\n'+id),/exact Git object ID/);
        assert.deepEqual(await read(empty),new Uint8Array(0));
        assert.deepEqual(await read(id),new Uint8Array(binary));
        return 'done';
    });
    assert.equal(result,'done');await assert.rejects(saved!(id),/closed/);
    const failure=Error('consumer failure');
    await assert.rejects(withGitBlobReader(root,async read=>{saved=read;await read(id);throw failure;}),error=>error===failure);
    await assert.rejects(saved!(id),/closed/);
    // A consumer cannot turn a dead/truncated subprocess into a successful
    // acquisition merely by catching a read error.
    await assert.rejects(withGitBlobReader(join(root,'missing'),async read=>{
        await assert.rejects(read(id));
        return 'must not succeed';
    }));
});

test('scoped historical view reads pinned content, rejects directory/missing paths, and preserves standalone access',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban Git tree '));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');
    git('config','core.autocrlf','false');
    const file=join(root,'a file £.bin'),binary=Buffer.from([10,0,255,13,10]);
    await writeFile(file,binary);await mkdir(join(root,'child'));await writeFile(join(root,'child','file'),'hello');
    git('add','.');git('commit','-qm','initial');const sha=git('rev-parse','HEAD');
    await writeFile(file,'working tree');
    const old=await gitRevisionFiles(root,sha);
    await withGitRevisionFiles(root,sha,async access=>{
        assert.deepEqual(await access.readDirectoryEntries(root),await old.readDirectoryEntries(root));
        assert.deepEqual(Buffer.from(await access.readBytes(file)),binary);
        assert.deepEqual(await access.readBytes(file),new Uint8Array(await old.readBytes(file)));
        await assert.rejects(access.readBytes(join(root,'child')),/Not a Git tree file/);
        await assert.rejects(access.readBytes(join(root,'absent')),/Not a Git tree file/);
        assert.equal(await access.inspect(file),'file');
    });
    await assert.rejects(withGitRevisionFiles(root,'HEAD',async()=>assert.fail('not an immutable revision')),/immutable Git commit SHA/);
    assert.equal(git('status','--porcelain').startsWith('M'),true);
});
