import {test} from 'node:test';
import assert from 'node:assert/strict';
import {previousBoot,validBootEvidence} from '../src/boot-evidence';
import type {BootEvidence} from '../src/boot-evidence';

test('Windows boot proof requires a later startup event on the same host',()=>{
    const old={kind:'windows',host:'worker1',record:100,time:1000} as const;
    const next={...old,record:101,time:2000};
    assert.ok(validBootEvidence(old));
    assert.ok(previousBoot(old,next));
    const insufficient:BootEvidence[]=[old,{...next,host:'worker2'},{...next,record:99},{...next,time:999},{...next,time:1000},{...next,record:100}];
    for(const evidence of insufficient)assert.equal(previousBoot(old,evidence),false);
    assert.equal(previousBoot({kind:'windows',host:'worker1',record:'100',time:1000},next),false);
    assert.equal(previousBoot({kind:'linux',host:'worker1',id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'},next),false);
});

import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {acquireManagerOwnership} from '../src/cache-lock';

test('manager ownership excludes a live process and recovers only with positive evidence',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-manager-owner-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const boot={kind:'linux',host:'machine',id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'} as const;
    const readBoot=async()=>boot;
    await acquireManagerOwnership(root,'worker1',readBoot,123,()=>false);
    await assert.rejects(acquireManagerOwnership(root,'worker1',readBoot,456,()=>false),/already in use/);
    await assert.rejects(acquireManagerOwnership(root,'worker1',async()=>undefined,456,()=>true),/already in use/);
    const results=await Promise.allSettled([456,789].map(pid=>acquireManagerOwnership(root,'worker1',readBoot,pid,old=>old===123)));
    const winners=results.flatMap(r=>r.status==='fulfilled'?[r.value]:[]);
    assert.equal(winners.length,1);await winners[0]!();
    const release=await acquireManagerOwnership(root,'worker1',readBoot,123,()=>false);await release();
});
