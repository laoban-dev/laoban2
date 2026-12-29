import {test} from 'node:test';
import assert from 'node:assert/strict';
import {value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {restartService} from '../src';
import type {ServiceDefinition,ServiceManager} from '../src';

function fakeManager(stopResult:ErrorsOr<void>,startResult:ErrorsOr<void>){
    const calls:string[]=[];
    const manager:ServiceManager={
        install:async definition=>{calls.push('install '+definition.id);return value(undefined);},
        uninstall:async id=>{calls.push('uninstall '+id);return value(undefined);},
        status:async id=>{calls.push('status '+id);return value('stopped');},
        stop:async id=>{calls.push('stop '+id);return stopResult;},
        start:async id=>{calls.push('start '+id);return startResult;}
    };
    return {calls,manager};
}
test('restart waits for a successful stop and preserves warnings in order',async()=>{
    const {calls,manager}=fakeManager({value:undefined,warnings:['drained']},{value:undefined,warnings:['started']});
    let finish!:()=>void;
    const waiting=new Promise<void>(resolve=>{finish=resolve;});
    const result=restartService({...manager,stop:async id=>{await waiting;return manager.stop(id);}},'worker-one');
    assert.deepEqual(calls,[]);
    finish();
    assert.deepEqual(await result,{value:undefined,warnings:['drained','started']});
    assert.deepEqual(calls,['stop worker-one','start worker-one']);
});
test('failed stop never starts a second service process',async()=>{
    const failure={errors:['stop timed out'],warnings:['still draining']};
    const {calls,manager}=fakeManager(failure,value(undefined));
    assert.deepEqual(await restartService(manager,'worker-one'),failure);
    assert.deepEqual(calls,['stop worker-one']);
});
test('restart propagates start failure and warnings from the completed stop',async()=>{
    const {calls,manager}=fakeManager({value:undefined,warnings:['drained']},{errors:['cannot start'],warnings:['not running']});
    assert.deepEqual(await restartService(manager,'worker-one'),{errors:['cannot start'],warnings:['drained','not running']});
    assert.deepEqual(calls,['stop worker-one','start worker-one']);
});
test('service definition carries a launch and graceful-stop argument vector without shell syntax',async()=>{
    const {calls,manager}=fakeManager(value(undefined),value(undefined));
    const definition:ServiceDefinition={id:'worker-one',displayName:'Worker One',
        process:{executable:'launcher with spaces',args:['admin','worker','start','--name','worker one'],workingDirectory:'machine directory'},
        gracefulStop:{executable:'launcher with spaces',args:['stop-worker','worker one'],workingDirectory:'machine directory'},
        startup:'automatic',stopTimeoutMs:60_000,restartOnFailure:{delayMs:1000}};
    assert.deepEqual(await manager.install(definition),value(undefined));
    assert.deepEqual(await manager.status(definition.id),value('stopped'));
    assert.deepEqual(await manager.uninstall(definition.id),value(undefined));
    assert.deepEqual(calls,['install worker-one','status worker-one','uninstall worker-one']);
});
