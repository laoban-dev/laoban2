import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {state} from '../../test-support/attention-support';

test('a committed supersession resolves a rebase even when the old download is removed',async t=>{
    const f=await deliveryFixture(runCli,t);
    const old=await f.make('old.zip');
    await f.put('source.txt','intervening\n');f.git('add','.');f.git('commit','-qm','intervening');
    await f.bad('receive','--file',old);await rm(old);
    const replacement=await f.make('replacement.zip',{change:{id:'replacement',attempt:1},supersedes:['review/first']});
    // Downloading a distinct replacement is not yet a durable supersession.
    assert.deepEqual((await state(f)).items.map(i=>i.state).sort(),['ready','rebase required']);
    await f.ok('receive','--file',replacement);await rm(replacement);
    assert.deepEqual((await state(f)).items,[]);
});
