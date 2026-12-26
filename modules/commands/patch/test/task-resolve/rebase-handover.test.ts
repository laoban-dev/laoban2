import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rm,readFile} from 'node:fs/promises';
import {decodeArchive} from '@laoban/zip-io';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {status,taskStatus,resolve} from '../../test-support/task-resolve-support';

test('rebase refreshes source and preserves patch number, original materials and attempt-specific handover evidence',async t=>{
    const f=await deliveryFixture(runCli,t);
    const original=await f.make('old.zip');await f.put('source.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');const first=(await status(f)).items[0]!;
    await rm(original);await f.put('other.txt','latest\n');f.git('add','.');f.git('commit','-qm','newer source');
    const output=await resolve(f,String(first.number),async()=>{});
    assert.equal(output.status,0,output.stderr);
    const archive=output.stdout.match(/^Upload current source ZIP: (.+)$/m)?.[1]?.trim();assert.ok(archive);
    const members=decodeArchive(await readFile(archive)),get=(path:string)=>new TextDecoder().decode(members.find(m=>m.path===path)?.bytes);
    assert.equal(get('other.txt'),'latest\n');assert.match(get('.laoban/handover/change.patch'),/original/);
    assert.match(get('.laoban/handover/FOR_AI.md'),/increment attempt to 2/);
    assert.deepEqual(JSON.parse(get('.laoban/handover/task.json')),{version:1,project:'@test/project',thread:{id:'review',title:'Review'}});
    const repeat=await resolve(f,String(first.number),async()=>{});
    assert.equal(repeat.status,0,repeat.stderr);
    assert.equal(repeat.stdout.match(/^Upload current source ZIP: (.+)$/m)?.[1]?.trim(),archive);
    const replacement=await f.make('rebased.zip',{change:{id:'first',attempt:2}});
    const ready=(await status(f)).items[0]!;assert.equal(ready.number,first.number);assert.equal(ready.resolution,undefined);
    await f.ok('receive','--file',replacement);
    const view=await status(f);assert.equal(view.items.length,0);assert.equal(view.recent[0]?.number,first.number);
    const task=(await taskStatus(f))[0]!;
    assert.equal(task.history.length,2);assert.ok(task.history.every(r=>r.number===first.number));
});
