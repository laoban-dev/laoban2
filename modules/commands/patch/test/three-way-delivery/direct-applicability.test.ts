import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';

test('direct applicability takes precedence without asking Git for three-way merge',async t=>{
    const f=await deliveryFixture(runCli,t);await f.make('ordinary.zip');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    const r=await runCli(f.root,['patch','receive'],{patchAccess:{...adapter,mergePatch:async()=>assert.fail('direct patch does not need merge')}});
    assert.equal(r.status,0,r.stderr);assert.doesNotMatch(r.stdout,/merged automatically/);
});
