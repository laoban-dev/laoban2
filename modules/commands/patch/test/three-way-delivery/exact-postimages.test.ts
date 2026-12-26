import {deliveryFixture,runCli,assertCommittedCheck} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeArchive,encodeArchive} from '@laoban/zip-io';
import {commit} from '../../test-support/three-way-delivery-support';
import type {Inbox} from '../../test-support/typed-fixture';

test('receive skips exact file postimages, integrates remaining changes and starts the ordinary check after commit',async t=>{
    const f=await deliveryFixture(runCli,t);
    f.git('config','core.abbrev','40');
    // Existing fixture constructs a one-file delivery. Construct the original
    // multi-file delta explicitly, preserving its full-index identities.
    const zip=await f.make('partial.zip');
    const {writeFile}=await import('node:fs/promises');
    const {execFileSync}=await import('node:child_process');
    await f.put('source.txt','changed\n');await f.put('other.txt','remaining\n');
    const patch=execFileSync('git',['-C',f.root,'diff','--binary','--full-index']);
    f.git('restore','--','source.txt','other.txt');
    const members=decodeArchive(await readFile(zip));
    await writeFile(zip,await encodeArchive(members.map(m=>m.path==='change.patch'?{...m,bytes:patch}:m)));
    await f.put('source.txt','changed\n');const previous=commit(f,'manual partial integration');
    const inbox=(JSON.parse(await f.ok('inbox','--json')) as Inbox);
    assert.equal(inbox.deliveries[0]!.state,'new');
    assert.deepEqual(inbox.deliveries[0]!.alreadyPresent,['source.txt']);
    const out=await f.ok('receive','--file',zip);
    assert.match(out,/Already present: 1 file\(s\)/);
    await assertCommittedCheck(f,out);
    assert.equal(f.git('rev-parse','HEAD^'),previous);
    assert.equal(f.git('diff','HEAD^','HEAD','--name-only'),'other.txt');
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'changed\n');
    assert.equal(await readFile(join(f.root,'other.txt'),'utf8'),'remaining\n');
    assert.equal(f.git('status','--porcelain'),'');
});
