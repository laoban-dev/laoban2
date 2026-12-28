import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeArchive} from '@laoban/zip-io';
import {base,first,commit} from '../../test-support/three-way-delivery-support';

test('genuine overlapping edit creates rebase archive, names conflicted file and never changes real index or HEAD',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.put('source.txt',base);commit(f,'baseline');
    const zip=await f.make('conflict.zip',{},'source.txt',first);
    const conflicting=base.replace('first','competing first');
    await f.put('source.txt',conflicting);const revision=commit(f,'intervening');
    const before=await readFile(join(f.root,'.git','index'));
    const r=await f.bad('receive','--file',zip);
    assert.match(r.stdout,/REBASE REQUIRED/);assert.match(r.stdout,/Unresolved files: source.txt/);
    assert.doesNotMatch(r.stdout,/Running laoban check/);
    assert.equal(f.sha(),revision);assert.equal(f.git('status','--porcelain'),'');
    assert.deepEqual(await readFile(join(f.root,'.git','index')),before);
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),conflicting);
    const archive=r.stdout.match(/^Review archive: (.+)$/m)![1]!.trim();
    const members=decodeArchive(await readFile(archive));
    const note=members.find(m=>m.path==='.laoban/handover/FOR_AI.md');
    assert.match(new TextDecoder().decode(note!.bytes),/Unresolved files:\s+source.txt/);
    await assert.rejects(access(join(f.root,'.laoban','state','delivery.lock')),{code:'ENOENT'});
    await assert.rejects(access(join(f.root,'.laoban','state','delivery.json')),{code:'ENOENT'});
});
