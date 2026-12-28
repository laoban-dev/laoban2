import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from '../../test-support/typed-fixture';
import {utimes} from 'node:fs/promises';

test('present delivery does not fail a batch of three verified integrations',async t=>{
    const f=await fixture(t);
    for(const file of ['third.txt','fourth.txt'])await f.put(file,'original\n');
    f.git('add','.');f.git('commit','-qm','add fixtures');
    const present=await f.make('present.zip');
    await f.put('source.txt','changed\n');await f.put('human.txt','manual\n');
    f.git('add','.');f.git('commit','-qm','manual work');
    const paths=[present];
    for(const [id,file] of [['one','other.txt'],['two','third.txt'],['three','fourth.txt']] as const)
        paths.push(await f.make(id+'.zip',{change:{id,attempt:1}},file,'new\n'));
    for(const [i,path] of paths.entries())await utimes(path,i+1,i+1);
    const head=f.sha();
    const received=await f.run('receive');
    assert.equal(received.status,0,received.stderr);
    assert.match(received.stdout,/PRESENT  present.zip/);
    assert.match(received.stdout,/Batch: 3 integrated and verified, 1 needs attention\./);
    assert.match(received.stdout,/Next: laoban task resolve/);
    assert.equal(f.git('rev-list','--count',head+'..HEAD'),'3');
    const next=await f.run('receive');
    assert.equal(next.status,0,next.stderr);
    assert.match(next.stdout,/Batch: 1 needs attention\./);
    assert.doesNotMatch(next.stdout,/No new deliveries|Running laoban check/);
});
