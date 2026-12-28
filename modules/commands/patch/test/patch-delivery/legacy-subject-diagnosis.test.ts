import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Inbox} from '../../test-support/typed-fixture';

test('same recent subject is a clearly qualified legacy diagnosis, not confirmed integration',async t=>{
    const f=await fixture(t);await f.make('rebased-manual.zip');
    await f.put('source.txt','changed, with a manual adaptation\n');f.git('add','source.txt');f.git('commit','-qm','refactor(architecture): verified change');const committed=f.sha();
    const status=(JSON.parse(await f.ok('inbox','--json')) as Inbox);assert.equal(status.deliveries[0]!.state,'likely-applied');assert.equal(status.deliveries[0]!.matchedCommit.evidence,'subject');
    const output=await f.ok('receive');assert.match(output,/LIKELY ALREADY APPLIED/);assert.match(output,/subject match; not proven/);assert.match(output,/Next: laoban task resolve/);assert.doesNotMatch(output,/No new deliveries/);assert.equal(f.sha(),committed);
    // Matching subject alone must not prevent a clean, distinct patch.
    await f.make('another.zip',{change:{id:'another',attempt:1}},'other.txt','new\n');
    await f.ok('receive');assert.notEqual(f.sha(),committed);assert.equal(await readFile(join(f.root,'other.txt'),'utf8'),'new\n');
});
