import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';

test('verify retains the original filename from Git after local metadata and ZIP disappear',async t=>{
    const f=await fixture(t);await f.make('older-receipt.zip');await f.ok('receive');
    const registry=join(f.root,'.laoban','state','threads.json');
    const records=JSON.parse(await readFile(registry,'utf8'));
    delete records.threads[0]!.deliveryFile;await writeFile(registry,JSON.stringify(records));
    assert.match(await f.ok('verify'),/Patch: older-receipt\.zip\nCommit: fix: verified change\n$/);
    await rm(join(f.incoming,'older-receipt.zip'));
    assert.match(await f.ok('verify'),/Patch: older-receipt\.zip\nCommit: fix: verified change\n$/);
});
