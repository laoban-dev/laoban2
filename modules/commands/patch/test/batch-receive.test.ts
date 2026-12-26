import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {CliResult} from '../test-support/typed-fixture';
import {deferred,waitForChecks} from '../test-support/batch-receive-support';

test('worker-start barrier reports an early receive failure and bounds a hung admission',async()=>{
    const never=deferred();
    await assert.rejects(waitForChecks(Promise.resolve({status:1,stdout:'integration failed',stderr:'diagnostic'}),never.promise,()=> 'no checks'),
        /Receive finished before expected checks started: no checks[\s\S]*integration failed[\s\S]*diagnostic/);
    const pending=new Promise<CliResult>(()=>{});
    await assert.rejects(waitForChecks(pending,never.promise,()=> 'no checks',5),/Timed out waiting for checks: no checks/);
    const ready=deferred();ready.resolve();
    await waitForChecks(pending,ready.promise,()=> 'ready');
});
