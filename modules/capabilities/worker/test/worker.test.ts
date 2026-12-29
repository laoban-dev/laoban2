import {test} from 'node:test';
import assert from 'node:assert/strict';
import {awaitJob,discoverWorkers,isLive,dispatchJob,parseJcl} from '../src/index';
import type {Heartbeat,WorkerView,WorkerStore,WorkerClock} from '../src/index';
const timing={heartbeatMs:2,pollMs:1,expiryMs:5};
const job={sessionId:'session-A',workerId:'worker-A',project:'test',sha:'a'.repeat(40),args:['check']};
const heartbeat=(timestamp:number,status:Heartbeat['status']='idle'):Heartbeat=>({timestamp,status});
const worker=(id:string,timestamp:number):WorkerView=>({registration:{id,name:id},heartbeat:heartbeat(timestamp)});
// Fail if a test unexpectedly exercises a store operation it did not arrange.
const unexpected=()=>assert.fail('Unexpected worker store operation');
const storeWith=(overrides:Partial<WorkerStore>):WorkerStore=>({
    publish:unexpected,workers:unexpected,removeExpired:unexpected,unregister:unexpected,
    requestStop:unexpected,stopRequested:unexpected,submit:unexpected,submitNew:unexpected,offers:unexpected,
    admit:unexpected,finish:unexpected,state:unexpected,jobDirectory:unexpected,job:unexpected,jobs:unexpected,...overrides
});
test('discovery expires only stale registrations and distinguishes expiry boundary',async()=>{
    const removed:[string,number][]=[];
    const store=storeWith({workers:async()=>[worker('live',6),worker('exact',5),worker('stale',1)],removeExpired:async(...args)=>{removed.push(args);}});
    assert.deepEqual(await discoverWorkers(store,10,5),[worker('live',6)]);
    assert.deepEqual(removed,[['exact',5],['stale',5]]);
    assert.equal(isLive(heartbeat(5),10,5),false);
});
test('missing registration waits until last heartbeat expires; completed result wins at expiry',async()=>{
    let now=0,reads=0;
    const clock:WorkerClock={now:()=>now,sleep:async ms=>{now+=ms;}};
    const store=storeWith({workers:async()=>[],state:async()=>{reads++;return {admission:{status:'accepted'},...(now===5&&reads===7?{result:{status:'succeeded'}}:{})};}});
    assert.deepEqual(await awaitJob(store,job,clock,timing,heartbeat(0)),{status:'succeeded'});
    assert.equal(now,5);
});
test('fresh heartbeat extends polling, failure leaves the job unchanged',async()=>{
    let now=0;const calls:string[]=[];
    const clock:WorkerClock={now:()=>now,sleep:async ms=>{now+=ms;}};
    const store=storeWith({workers:async()=>now===3?[worker(job.workerId,3)]:[],state:async id=>{calls.push(id);return {admission:{status:'accepted'}};}});
    assert.deepEqual(await awaitJob(store,job,clock,timing,heartbeat(0)),{status:'failed',reason:'Worker heartbeat expired: worker-A'});
    assert.equal(now,8);assert.ok(calls.every(id=>id===job.sessionId));
});

test('dispatch rotates after explicit rejection; accepted heartbeat loss is terminal',async()=>{
    let now=0;const offers:string[]=[];
    const clock:WorkerClock={now:()=>now,sleep:async ms=>{now+=ms;}};
    const live=(id:string)=>({registration:{id,name:id},heartbeat:{timestamp:0,status:'idle' as const,execution:true as const}});
    const store=storeWith({
        workers:async()=>[live('a'),live('b')],
        state:async id=>id==='a'?{admission:{status:'rejected',reason:'busy'}}:{admission:{status:'accepted'}}
    });
    const result=await dispatchJob(store,clock,timing,async w=>{
        const id=w.registration.id;offers.push(id);return {...job,sessionId:id,workerId:id};
    },async()=>{},()=>{});
    assert.deepEqual(offers,['a','b']);
    assert.deepEqual(result.result,{status:'failed',reason:'Worker heartbeat expired: b'});
});

test('script JCL round-trips arbitrary names and template arguments; rejects routing overrides',()=>{
    const invocation={name:'custom-task',directory:'modules/example',workspace:'.',session:'2026-12-26-001-custom-task',rootCommand:'custom-task'};
    const scriptJob={...job,sync:'none',script:invocation,args:['custom-task','--all','--module=example','--','two words','--worker']};
    assert.deepEqual(parseJcl(scriptJob),scriptJob);
    for(const bad of [
        {...scriptJob,args:['another-script']},
        {...scriptJob,args:['custom-task','--runtime-config=elsewhere']},
        {...scriptJob,args:['custom-task','--worker']},
        {...scriptJob,script:{...invocation,directory:'../outside'}},
        {...scriptJob,script:{...invocation,name:'--help'},args:['--help']},
        {...scriptJob,script:undefined}
    ])assert.throws(()=>parseJcl(bad),/Invalid JCL/);
    assert.deepEqual(parseJcl({...job,sync:'none',args:[]}),{...job,sync:'none',args:[]});
});

test('queue reports actual pool capacity and retains the existing wait/offer behaviour',async()=>{
    let now=0;
    const messages:string[]=[];
    const clock:WorkerClock={now:()=>now,sleep:async ms=>{now+=ms;}};
    const execution=(id:string,status:Heartbeat['status'],timestamp=now):WorkerView=>({
        registration:{id,name:id},heartbeat:{timestamp,status,execution:true}
    });
    const removed:string[]=[];
    const store=storeWith({
        workers:async()=>now===0?[execution('busy','busy'),execution('stopping','stopping'),
            worker('sync-only',now),execution('expired','idle',-10)]:[execution('ready','idle')],
        removeExpired:async id=>{removed.push(id);},
        state:async()=>({admission:{status:'accepted'},result:{status:'succeeded',revision:job.sha}})
    });
    const offers:string[]=[];
    const result=await dispatchJob(store,clock,timing,async w=>{
        offers.push(w.registration.id);return {...job,workerId:w.registration.id};
    },async()=>{},message=>messages.push(message));
    assert.deepEqual(offers,['ready']);
    assert.deepEqual(removed,['expired']);
    assert.deepEqual(messages,['Waiting for an available environment worker (0 available, 1 busy, 1 stopping, 1 without execution capability, 1 expired)']);
    assert.equal(result.result.revision,job.sha);
});
