import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';
import {deliveryFixture} from '../test-support/delivery-fixture.mjs';

test('status and receive agree on a delivery whose only baseline drift is CRLF to LF',async t=>{
    const f=await deliveryFixture(runCli,t);
    f.git('config','core.autocrlf','false');
    await f.put('source.txt','original\r\n');
    f.git('add','source.txt');f.git('commit','-qm','CRLF baseline');
    await f.make('line-ending-patch.zip',{},'source.txt','changed\r\n');
    await f.put('source.txt','original\n');
    f.git('add','source.txt');f.git('commit','-qm','LF normalisation');
    const before=f.sha();
    assert.match(await f.ok('status'),/NEW  line-ending-patch\.zip/);
    assert.equal(f.git('status','--porcelain'),'');
    assert.equal(f.sha(),before);
    assert.match(await f.ok('receive'),/check PASSED/);
    assert.notEqual(f.sha(),before);
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'changed\n');
    assert.equal(f.git('status','--porcelain'),'');
    assert.match(f.git('log','-1','--format=%B'),/Change-Id: first/);
});
