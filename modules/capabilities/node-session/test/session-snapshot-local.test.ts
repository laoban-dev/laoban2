import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localSessionHistorySnapshotStore} from '../src';
import {renameLocalFile} from '@laoban/filesystem-local';
import type {SessionHistorySnapshot} from '@laoban/session';

const sample:SessionHistorySnapshot={version:1,capturedAt:'2026-12-28T12:00:00Z',records:[]};
test('snapshot publication is atomic, tolerates corruption and never revives a cleaned generation',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-snapshot-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const marker=join(root,'.laoban'),dir=join(marker,'cache'),file=join(dir,'session-history.json');
    await mkdir(marker);
    const store=localSessionHistorySnapshotStore(renameLocalFile),first=await store.open(root);assert.ok(first);
    assert.equal(first.snapshot,undefined);await first.publish(sample);
    const next={...sample,capturedAt:'2026-12-28T13:00:00Z'};
    const second=await store.open(root);assert.ok(second);assert.deepEqual(second.snapshot,sample);
    await Promise.all([first.publish(sample),second.publish(next)]);
    assert.ok([sample.capturedAt,next.capturedAt].includes(JSON.parse(await readFile(file,'utf8')).capturedAt));
    const bytes=await readFile(file,'utf8');
    const failing=await localSessionHistorySnapshotStore(async()=>{throw Error('rename failed');}).open(root);assert.ok(failing);
    await assert.rejects(failing.publish(sample),/rename failed/);
    assert.equal(await readFile(file,'utf8'),bytes);assert.deepEqual(await readdir(dir),['session-history.json']);
    await writeFile(file,'{bad');
    assert.equal((await store.open(root))?.snapshot,undefined);
    await rm(dir,{recursive:true});await mkdir(dir);
    await first.publish(sample);assert.deepEqual(await readdir(dir),[]);
    const replacement=await store.open(root);assert.ok(replacement);
    await replacement.publish(next);assert.deepEqual((await store.open(root))?.snapshot,next);
});
test('snapshot store refuses a linked cache directory',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-snapshot-link-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const marker=join(root,'.laoban'),outside=join(root,'outside');await mkdir(marker);await mkdir(outside);
    await symlink(outside,join(marker,'cache'),'junction');
    assert.equal(await localSessionHistorySnapshotStore(renameLocalFile).open(root),undefined);
    assert.deepEqual(await readdir(outside),[]);
});
