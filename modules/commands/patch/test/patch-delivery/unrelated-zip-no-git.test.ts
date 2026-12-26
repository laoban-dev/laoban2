import {runCli,fixture} from '../../test-support/typed-fixture';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFile,access} from 'node:fs/promises';
import {join} from 'node:path';

test('unrelated ZIP inbox avoids expensive Git status and history acquisition',async t=>{
    const f=await fixture(t);
    await writeFile(join(f.incoming,'holiday.zip'),'irrelevant');
    await f.make('other-project.zip',{project:'@other/project'});
    const access=nativeDeliveryAccess(gitProjectRoot);
    const unexpected=()=>{throw Error('Unnecessary Git acquisition');};
    const result=await runCli(f.root,['patch','inbox','--json'],{patchAccess:{...access,status:unexpected,recent:unexpected,history:unexpected}});
    assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout).deliveries,[]);
});
