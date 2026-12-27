import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {DeliveryResult,DeliverySession} from '../src';
import {localVerificationBatch} from '../src/delivery/local-batch';
import {deferred} from '../test-support/batch-receive-support';

function member(n:number,events:string[],onUpdate?:()=>Promise<void>){
    const result:DeliveryResult={};
    const session:DeliverySession={id:'session-'+n,rootCommand:'patch receive',update:async()=>{
        events.push(n+':'+result.phase);
        await onUpdate?.();
    }};
    return {revision:String(n).repeat(40),filename:n+'.zip',result,session};
}

test('local batch waits for all admissions and runs one check at the final revision',async()=>{
    const events:string[]=[],batch=localVerificationBatch(),gate=deferred(),checking=deferred();
    const first=member(1,events,()=>gate.promise),last=member(2,events);
    const a=batch.join(first),b=batch.join(last);
    let calls=0;
    const verifying=batch.verify(async()=>true,async m=>{
        calls++;assert.equal(m,last);
        assert.equal(first.result.phase,'check running');
        assert.equal(last.result.phase,'check running');
        assert.deepEqual(first.result.batch,{revision:last.revision,session:last.session.id,members:[
            {revision:first.revision,session:first.session.id,filename:first.filename},
            {revision:last.revision,session:last.session.id,filename:last.filename},
        ]});
        assert.deepEqual(last.result.batch,first.result.batch);
        checking.resolve();
        m.result.check=true;m.result.headMoved=false;
    },line=>events.push(line.trim()));
    assert.deepEqual(events,['1:check queued','2:check queued']);
    assert.equal(calls,0);
    gate.resolve();await checking.promise;await Promise.all([verifying,a,b]);
    assert.equal(calls,1);
    assert.deepEqual(events,['1:check queued','2:check queued','Local batch check includes 2 deliveries:\n  Delivery — 1.zip\n  Delivery — 2.zip','1:check running','2:check running']);
    assert.equal(first.result.check,true);
    assert.equal(first.result.headMoved,false);
});

test('one shared failure propagates the actual handover and failure report to every member',async()=>{
    const events:string[]=[],batch=localVerificationBatch(),first=member(1,events),last=member(2,events);
    const failure=Error('shared failure');
    const a=assert.rejects(batch.join(first),error=>error===failure),b=assert.rejects(batch.join(last),error=>error===failure);
    let calls=0;
    await batch.verify(async()=>true,async m=>{
        calls++;assert.equal(m,last);
        Object.assign(m.result,{phase:'check failed — handover',check:false,headMoved:false,archive:'handover.zip',failureReport:'failure.md'});
        throw failure;
    },()=>{});
    await Promise.all([a,b]);
    assert.equal(calls,1);
    assert.deepEqual(first.result,last.result);
});

test('unsafe intake defers verification and releases queued members without proof',async()=>{
    const events:string[]=[],batch=localVerificationBatch(),first=member(1,events),last=member(2,events);
    const a=batch.join(first),b=batch.join(last);
    await batch.verify(async()=>false,async()=>assert.fail('unsafe intake must not check'),line=>events.push(line.trim()));
    await Promise.all([a,b]);
    assert.deepEqual(first.result,{phase:'check queued'});
    assert.deepEqual(last.result,{phase:'check queued'});
    assert.match(events.at(-1)!,/Local check deferred: recover the interrupted delivery or clean the working tree/);
});

test('inconclusive shared verification is never promoted to proof at an earlier revision',async()=>{
    const events:string[]=[],batch=localVerificationBatch(),first=member(1,events),last=member(2,events);
    const a=batch.join(first),b=batch.join(last);
    await batch.verify(async()=>true,async m=>{
        m.result.check=true;m.result.headMoved=true;
    },()=>{});
    await Promise.all([a,b]);
    assert.equal(first.result.headMoved,true);
    assert.equal(last.result.headMoved,true);
    assert.equal(first.result.batch?.revision,last.revision);
});

test('empty and single-member local batches do not invent shared verification metadata',async()=>{
    const events:string[]=[],empty=localVerificationBatch();
    await empty.verify(async()=>assert.fail('empty batch must not check safety'),async()=>assert.fail('empty batch must not check'),()=>{});
    const batch=localVerificationBatch(),one=member(1,events),joined=batch.join(one);
    await batch.verify(async()=>true,async m=>{assert.equal(m,one);m.result.check=true;},()=>assert.fail('single member must not report a shared batch'));
    await joined;
    assert.equal(one.result.batch,undefined);
    assert.equal(one.result.check,true);
});

test('failed session update releases every member and does not start a check',async()=>{
    const events:string[]=[],batch=localVerificationBatch(),failure=Error('session unavailable');
    const first=member(1,events,async()=>{throw failure;}),last=member(2,events);
    const a=assert.rejects(batch.join(first),e=>e===failure),b=assert.rejects(batch.join(last),e=>e===failure);
    await batch.verify(async()=>true,async()=>assert.fail('unrecorded admissions must not check'),()=>{});
    await Promise.all([a,b]);
});
