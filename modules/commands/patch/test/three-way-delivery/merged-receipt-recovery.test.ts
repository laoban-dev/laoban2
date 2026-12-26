import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {base,first,second,combined,commit} from '../../test-support/three-way-delivery-support';

test('a merged delivery uses ordinary receipt recovery after an interrupted commit',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.put('source.txt',base);commit(f,'baseline');await f.make('merge.zip',{},'source.txt',first);
    await f.put('source.txt',second);const previous=commit(f,'intervening');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    const interrupted=await runCli(f.root,['patch','receive'],{patchAccess:{...adapter,commit:async()=>{throw Error('interrupted');}}});
    assert.notEqual(interrupted.status,0);assert.match(interrupted.stdout,/merged automatically/);
    assert.equal(f.sha(),previous);assert.match(f.git('status','--porcelain'),/^M  source.txt/);
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),combined);
    const out=await f.ok('receive');assert.match(out,/Recovering interrupted delivery/);assert.match(out,/check PASSED/);
    assert.equal(f.git('rev-parse','HEAD^'),previous);assert.equal(f.git('status','--porcelain'),'');
});
