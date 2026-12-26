import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rm,readdir} from 'node:fs/promises';
import type {Inbox} from '../../test-support/typed-fixture';

test('committed supersession is recognised from recent and older Git history even without replacement ZIP',async t=>{
    const f=await fixture(t);
    const original=await f.make('original.zip');
    const laterAttempt=await f.make('original-v2.zip',{change:{id:'first',attempt:2}});
    const stillApplicable=await f.make('applicable.zip',{change:{id:'applicable',attempt:1}},'other.txt','still applicable\n');
    const sameIdOtherThread=await f.make('other-thread.zip',{thread:{id:'another',title:'Another'}},'other.txt','other thread\n');
    const replacement=await f.make('replacement.zip',{thread:{id:'combined',title:'Combined'},change:{id:'replacement',attempt:1},supersedes:['review/first','review/applicable']},'source.txt','combined\n');
    const before=(JSON.parse(await f.ok('inbox','--all','--json')) as Inbox).deliveries;
    assert.equal(before.find(r=>r.path===laterAttempt)!.state,'new');
    assert.equal(before.find(r=>r.path===stillApplicable)!.state,'new');
    await f.ok('receive','--file',replacement);const committed=f.sha();
    assert.match(f.git('log','-1','--format=%B'),/Supersedes: review\/applicable\nSupersedes: review\/first/);
    const assertSuperseded=async()=>{
        const rows=(JSON.parse(await f.ok('inbox','--all','--json')) as Inbox).deliveries;
        for(const path of [original,laterAttempt,stillApplicable]){
            const row=rows.find(r=>r.path===path)!;
            assert.equal(row.state,'superseded');
            assert.deepEqual(row.matchedCommit,{revision:committed,subject:'fix: verified change',evidence:'supersedes'});
        }
        assert.equal(rows.find(r=>r.path===sameIdOtherThread)!.state,'new');
        assert.doesNotMatch(await f.ok('inbox'),/original.zip|original-v2.zip|applicable.zip/);
    };
    await assertSuperseded();
    await rm(replacement); // Git, not the inbox, is the durable source of truth.
    await f.put('new-human-file.txt','intervening\n');f.git('add','new-human-file.txt');f.git('commit','-qm','human change');
    await assertSuperseded();const head=f.sha();
    const output=await f.ok('receive','--file',original);
    assert.match(output,/SUPERSEDED  original.zip/);assert.match(output,new RegExp(committed.slice(0,12)));
    assert.doesNotMatch(output,/REBASE REQUIRED|Running laoban check/);assert.equal(f.sha(),head);
    assert.equal((await readdir(f.root)).filter(n=>n.startsWith('review-')).length,0);
    await f.ok('receive','--file',sameIdOtherThread);assert.notEqual(f.sha(),head);
});
