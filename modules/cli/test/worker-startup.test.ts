import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ChildProcess} from 'node:child_process';
import {PassThrough} from 'node:stream';
import type {WorkerView} from '@laoban/worker';
import {waitForWorkerStartup,workerStartupTimeout} from '../test-support/worker-startup';

const ready:WorkerView={registration:{id:'worker-id',name:'checker'},heartbeat:{timestamp:1,status:'idle',execution:true}};
const other:WorkerView={registration:{id:'other-id',name:'other'},heartbeat:{timestamp:1,status:'idle',execution:true}};
const matches=(view:WorkerView)=>view.registration.name==='checker'&&view.heartbeat.execution===true;
function fixture(){
    const child=new ChildProcess(),stdout=new PassThrough(),stderr=new PassThrough();
    child.stdout=stdout;child.stderr=stderr;
    let now=0;
    const clock={now:()=>now,wait:async(ms:number)=>{now+=ms;}};
    return {child,stdout,stderr,clock};
}
test('startup accepts the matching worker after the former 20s deadline and ignores other registrations',async()=>{
    const f=fixture();
    const observed=await waitForWorkerStartup(f.child,async()=>f.clock.now()<25_000?[other]:[other,ready],matches,'checker',f.clock);
    assert.equal(observed,ready);
    assert.ok(f.clock.now()>=25_000);
    assert.ok(f.clock.now()<workerStartupTimeout);
});
test('startup times out once at the shared deadline with bounded console and observed registration evidence',async()=>{
    const f=fixture();
    const result=waitForWorkerStartup(f.child,async()=>[other],matches,'checker',f.clock);
    f.stdout.write('discard-this-prefix'+'x'.repeat(2000)+'stdout tail');
    f.stderr.write('stderr tail');
    await assert.rejects(result,(error:Error)=>{
        assert.match(error.message,/Timed out after 60000ms waiting for checker/);
        assert.match(error.message,/"name":"other","status":"idle","execution":true/);
        assert.match(error.message,/stdout tail/);
        assert.match(error.message,/stderr tail/);
        assert.doesNotMatch(error.message,/discard-this-prefix/);
        return true;
    });
    assert.equal(f.clock.now(),workerStartupTimeout);
});
test('startup reports spawn errors and process exits without waiting out the deadline',async()=>{
    const f=fixture(),failure=Error('Access denied');
    const result=waitForWorkerStartup(f.child,async()=>[],matches,'checker',f.clock);
    f.child.emit('error',failure);
    await assert.rejects(result,{message:/Worker could not start: checker/,cause:failure});
    assert.ok(f.clock.now()<workerStartupTimeout);
    const exited=fixture();
    Object.defineProperty(exited.child,'exitCode',{value:7});
    await assert.rejects(waitForWorkerStartup(exited.child,async()=>[],matches,'checker',exited.clock),/Worker exited before readiness \(7\): checker/);
    assert.equal(exited.clock.now(),0);
    const signalled=fixture();
    Object.defineProperty(signalled.child,'signalCode',{value:'SIGTERM'});
    await assert.rejects(waitForWorkerStartup(signalled.child,async()=>[],matches,'checker',signalled.clock),/Worker exited before readiness \(SIGTERM\): checker/);
    assert.equal(signalled.clock.now(),0);
});
