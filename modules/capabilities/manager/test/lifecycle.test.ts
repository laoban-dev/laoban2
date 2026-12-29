import {test} from 'node:test';
import assert from 'node:assert/strict';
import {value,errors} from '@laoban/errors';
import type {ServiceManager,ServiceStatus} from '@laoban/service';
import {lifecycle} from '../src';
import type {ManagerState,ManagerRequest} from '../src';

const request=(action:ManagerRequest['action'],version?:string):ManagerRequest=>({id:'1'.repeat(36),worker:'worker1',action,issuedAt:1,signature:'a'.repeat(86)+'==',...(version?{version}:{})});
function fixture(initial:ManagerState={version:'2.2.0',desiredRunning:true},initialStatus:ServiceStatus='running'){
    let state=initial,status=initialStatus,failReady:string|undefined,failStop=false,failStage=false;
    const calls:string[]=[];
    const services:ServiceManager={
        install:async()=>value(undefined),uninstall:async()=>value(undefined),status:async()=>value(status),
        stop:async()=>{calls.push('stop');if(failStop)return errors('stop timed out');status='stopped';return value(undefined);},
        start:async()=>{calls.push('start '+state.version);status='running';return value(undefined);}
    };
    const ports={services,serviceId:'worker-service',readState:async()=>state,saveState:async(s:ManagerState)=>{state=s;calls.push('state '+s.version+' '+s.desiredRunning+(s.pending?' pending':''));},
        stage:async(v:string)=>{calls.push('stage '+v);if(failStage)throw Error('download failed');},
        launchIdentity:async()=> 'old-registration',
        ready:async(v:string,previous?:string)=>{calls.push('ready '+v+' '+previous);if(v===failReady)throw Error('registration failed');}};
    return {ports,manager:lifecycle(ports),calls,state:()=>state,status:()=>status,setStatus:(s:ServiceStatus)=>{status=s;},
        failReady:(v:string|undefined)=>{failReady=v;},failStop:()=>{failStop=true;},failStage:()=>{failStage=true;}};
}
test('stage before drain, switch only after stopped, verify fresh worker before committing update',async()=>{
    const f=fixture();
    assert.equal(await f.manager.execute(request('update','2.2.1')),'Updated to 2.2.1');
    assert.deepEqual(f.calls,['stage 2.2.1','state 2.2.0 false pending','stop','state 2.2.1 false pending','start 2.2.1','ready 2.2.1 old-registration','state 2.2.1 true']);
    assert.deepEqual(f.state(),{version:'2.2.1',desiredRunning:true});
});
test('download failure does not drain or switch the current worker',async()=>{
    const f=fixture();f.failStage();
    await assert.rejects(f.manager.execute(request('update','2.2.1')),/download failed/);
    assert.deepEqual(f.calls,['stage 2.2.1']);assert.equal(f.status(),'running');
});
test('failed readiness rolls back the version and proves the previous worker is running',async()=>{
    const f=fixture();f.failReady('2.2.1');
    await assert.rejects(f.manager.execute(request('update','2.2.1')),/rolled back to 2.2.0/);
    assert.deepEqual(f.state(),{version:'2.2.0',desiredRunning:true});
    assert.deepEqual(f.calls.slice(-5),['stop','state 2.2.0 false pending','start 2.2.0','ready 2.2.0 old-registration','state 2.2.0 true']);
});
test('stop timeout never switches or starts another worker; transaction remains for recovery',async()=>{
    const f=fixture();f.failStop();
    await assert.rejects(f.manager.execute(request('update','2.2.1')),/rollback incomplete/);
    assert.equal(f.state().version,'2.2.0');assert.ok(f.state().pending);
    assert.ok(!f.calls.some(c=>c.startsWith('start ')));
    assert.equal(await f.manager.monitor(),false);
});
test('a restarted manager rolls back an interrupted pointer switch before accepting work',async()=>{
    const f=fixture({version:'2.2.1',desiredRunning:false,pending:{previous:'2.2.0',target:'2.2.1',wasRunning:true}});
    await assert.rejects(f.manager.execute(request('restart')),/recovery is pending/);
    await lifecycle(f.ports).recover();
    assert.deepEqual(f.state(),{version:'2.2.0',desiredRunning:true});
    assert.equal(f.status(),'running');
});
test('intentional stop survives monitoring; only a definitively stopped desired worker restarts',async()=>{
    const f=fixture();
    f.setStatus('stopping');assert.equal(await f.manager.monitor(),false);
    f.setStatus('stopped');assert.equal(await f.manager.monitor(),true);
    await f.manager.execute(request('stop'));assert.equal(await f.manager.monitor(),false);
    await f.manager.execute(request('start'));assert.equal(f.state().desiredRunning,true);
});
test('update of an intentionally stopped worker retains stopped state without accepting jobs',async()=>{
    const f=fixture({version:'2.2.0',desiredRunning:false},'stopped');
    assert.match(await f.manager.execute(request('update','2.2.1')),/remains stopped/);
    assert.equal(f.status(),'stopped');assert.ok(!f.calls.some(c=>c.startsWith('start ')));
});
test('update restarts a crashed but desired-running worker instead of disabling supervision',async()=>{
    const f=fixture({version:'2.2.0',desiredRunning:true},'stopped');
    assert.equal(await f.manager.execute(request('update','2.2.1')),'Updated to 2.2.1');
    assert.equal(f.status(),'running');assert.equal(f.state().desiredRunning,true);
    assert.ok(!f.calls.includes('stop'));
});

test('same-version update verifies running worker and repairs a stopped desired worker',async()=>{
    const f=fixture({version:'2.2.0',desiredRunning:true},'stopped');
    assert.match(await f.manager.execute(request('update','2.2.0')),/verified/);
    assert.equal(f.status(),'running');assert.ok(f.calls.includes('ready 2.2.0 old-registration'));
    f.failReady('2.2.0');
    await assert.rejects(f.manager.execute(request('update','2.2.0')),/registration failed/);
});
test('monitor reconciles an unexpected running worker to intentionally stopped',async()=>{
    const f=fixture({version:'2.2.0',desiredRunning:false},'running');
    assert.equal(await f.manager.monitor(),false);assert.equal(f.status(),'stopped');
    f.setStatus('running');
    assert.match(await f.manager.execute(request('update','2.2.0')),/stopped/);
    assert.equal(f.status(),'stopped');
});
test('restart preserves desired running state even if drain fails, and diagnostics work during rollback',async()=>{
    const f=fixture();f.failStop();
    await assert.rejects(f.manager.execute(request('restart')),/stop timed out/);
    assert.equal(f.state().desiredRunning,true);
    const p=fixture({version:'2.2.1',desiredRunning:false,pending:{previous:'2.2.0',target:'2.2.1',wasRunning:true}});
    assert.match(await p.manager.execute(request('diagnostics')),/rollback pending/);
});

test('interrupted rollback after restoring the old pointer retries readiness without a second drain',async()=>{
    const f=fixture({version:'2.2.1',desiredRunning:false,pending:{previous:'2.2.0',target:'2.2.1',wasRunning:true}});
    f.failReady('2.2.0');
    await assert.rejects(f.manager.recover(),/registration failed/);
    assert.equal(f.state().pending?.phase,'rollback-restored');
    assert.equal(f.calls.filter(c=>c==='stop').length,1);
    f.failReady(undefined);
    await f.manager.recover();
    assert.equal(f.calls.filter(c=>c==='stop').length,1);
    assert.deepEqual(f.state(),{version:'2.2.0',desiredRunning:true});
});
