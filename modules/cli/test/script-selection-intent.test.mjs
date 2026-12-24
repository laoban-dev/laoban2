// Behavioural ports from Haskell CliSpec (testScriptCommands/testPlanViews).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {fixture} from '../test-support/script-selection-fixture.mjs';

test('CLI resolves intent for direct, script and ad-hoc forms; conflicting flags fail before discovery',async t=>{
    const {root,run,success,inspect}=await fixture(t);
    const p=await inspect('intent','hello','--plan','normalised');
    assert.deepEqual(p,await inspect('intent','hello','--make','--plan','normalised'));
    assert.deepEqual(p.options,{mode:'make',clean:false});
    assert.deepEqual(p.nodes.map(n=>n.action.command),['echo make false hello']);
    const b=await inspect('intent','hello','--build','--plan','normalised');
    assert.deepEqual(b.options,{mode:'build',clean:false});
    assert.deepEqual(b.nodes.map(n=>n.action.command),['echo build false hello','echo build-only']);
    assert.deepEqual((await inspect('intent','hello','--build','--plan','expanded')).options,b.options);
    assert.match((await success('script','intent','hello','--build')).stdout,/build false hello/);
    assert.equal((await success('run','global:echo ${options.mode}','--build')).stdout.trim(),'build');
    assert.equal((await success('intent','--','--build')).stdout.trim(),'make false --build');
    for(const args of [['intent'],['script','intent'],['run','global:echo no']]){
        const conflict=await run(...args,'--make','--build','--directory',join(root,'missing'));
        assert.notEqual(conflict.status,0);assert.match(conflict.stderr,/--make.*--build/);assert.equal(conflict.stdout,'');
    }
});
