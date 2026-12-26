import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {encodeArchive} from '@laoban/zip-io';
import {bytes} from '../../test-support/patch-delivery-support';

test('recognised but malformed delivery is diagnosed, and ignored archives do not block receive',async t=>{
    const f=await fixture(t);await f.make();
    await writeFile(join(f.incoming,'broken-patch.zip'),await encodeArchive([{path:'change.yaml',bytes:bytes('not a manifest'),modifiedAt:new Date(2000,0,1)}]));
    await writeFile(join(f.incoming,'normal-patch.zip'),'irrelevant');
    const output=await f.ok('inbox');assert.match(output,/INVALID.*broken-patch.zip/);assert.doesNotMatch(output,/normal-patch.zip/);
    await f.ok('receive');
    assert.doesNotMatch(await f.ok('inbox'),/COMMITTED/);
    assert.match(await f.ok('inbox','--all'),/COMMITTED  one-patch\.zip/);
});
