import {test} from 'node:test';
import assert from 'node:assert/strict';
import {awaitJob,discoverWorkers,isLive} from '../src/index';
const timing={heartbeatMs:2,pollMs:1,expiryMs:5};
const job={sessionId:'session-A',workerId:'worker-A',project:'test',sha:'a'.repeat(40),args:['check']};
const heartbeat=(timestamp,status='idle')=>({timestamp,status});
const worker=(id,timestamp)=>({registration:{id,name:id},heartbeat:heartbeat(timestamp)});
test('discovery expires only stale registrations and distinguishes expiry boundary',async()=>{
    const removed=[];
    const store={workers:async()=>[worker('live',6),worker('exact',5),worker('stale',1)],removeExpired:async(...args)=>removed.push(args)};
    assert.deepEqual(await discoverWorkers(store,10,5),[worker('live',6)]);
    assert.deepEqual(removed,[['exact',5],['stale',5]]);
    assert.equal(isLive(heartbeat(5),10,5),false);
});
test('missing registration waits until last heartbeat expires; completed result wins at expiry',async()=>{
    let now=0,reads=0;
    const clock={now:()=>now,sleep:async ms=>{now+=ms;}};
    const store={workers:async()=>[],state:async()=>{reads++;return {admission:{status:'accepted'},...(now===5&&reads===7?{result:{status:'succeeded'}}:{})};}};
    assert.deepEqual(await awaitJob(store,job,clock,timing,heartbeat(0)),{status:'succeeded'});
    assert.equal(now,5);
});
test('fresh heartbeat extends polling, failure leaves the job unchanged',async()=>{
    let now=0;const calls=[];
    const clock={now:()=>now,sleep:async ms=>{now+=ms;}};
    const store={workers:async()=>now===3?[worker(job.workerId,3)]:[],state:async id=>{calls.push(id);return {admission:{status:'accepted'}};}};
    assert.deepEqual(await awaitJob(store,job,clock,timing,heartbeat(0)),{status:'failed',reason:'Worker heartbeat expired: worker-A'});
    assert.equal(now,8);assert.ok(calls.every(id=>id===job.sessionId));
});
