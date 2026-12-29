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
