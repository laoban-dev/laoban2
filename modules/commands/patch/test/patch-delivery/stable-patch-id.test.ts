import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import type {Inbox} from '../../test-support/typed-fixture';

test('manual commit is identified by stable patch ID even with a different commit message',async t=>{
    const f=await fixture(t);const file=await f.make('legacy.zip');
    await f.put('source.txt','changed\n');f.git('add','source.txt');f.git('commit','-qm','refactor: manually integrated');const committed=f.sha();
    const status=(JSON.parse(await f.ok('inbox','--json')) as Inbox);assert.equal(status.deliveries[0]!.state,'already-applied');
    assert.deepEqual(status.deliveries[0]!.matchedCommit,{revision:committed,subject:'refactor: manually integrated',evidence:'patch-id'});
    for(let attempt=0;attempt<2;attempt++){
        assert.equal((await f.ok('receive')).trim(),'No new deliveries.');
        assert.equal(f.sha(),committed);
    }
    for(const output of [await f.ok('receive','--full'),await f.ok('receive','--file',file),await f.ok('inbox','--all')]){
        assert.match(output,/ALREADY APPLIED  legacy\.zip/);
        assert.match(output,new RegExp(committed.slice(0,12)));
    }
    assert.equal(f.sha(),committed);assert.ok(!(await readdir(f.root)).some(x=>x.startsWith('review-')));
    await f.put('.laoban/config.yaml',JSON.stringify({patches:{directory:f.incoming,gitHistoryDepth:2}}));
    await f.make('new.zip',{change:{id:'new',attempt:1}},'other.txt','new\n');
    const output=await f.ok('receive');
    assert.match(output,/Receiving Review/);assert.doesNotMatch(output,/legacy\.zip|ALREADY APPLIED|No new deliveries/);
    assert.notEqual(f.sha(),committed);
    assert.equal((await f.ok('receive')).trim(),'No new deliveries.');
    // Once the proof is outside the configured history window, never silently accept uncertainty.
    await f.put('.laoban/config.yaml',JSON.stringify({patches:{directory:f.incoming,gitHistoryDepth:1}}));
    const uncertain=await f.run('receive');assert.equal(uncertain.status,0,uncertain.stderr);assert.match(uncertain.stdout,/PRESENT  legacy\.zip/);
    assert.match(uncertain.stdout,/Next: laoban task resolve/);assert.doesNotMatch(uncertain.stdout,/No new deliveries/);
});
