import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {restartService} from '@laoban/service';
import type {ServiceDefinition} from '@laoban/service';
import {createWinSwServiceManager} from '../src';
import {renderWinSwXml} from '../src/configuration';
import type {WinSwHost,WindowsService} from '../src';
import type {WinSwCommand} from '../src/host';

const definition:ServiceDefinition={
    id:'worker-one',displayName:'Worker One',
    process:{executable:'C:\\node.exe',args:['admin','worker','start'],workingDirectory:'C:\\laoban'},
    gracefulStop:{executable:'C:\\node.exe',args:['admin','worker','stop'],workingDirectory:'C:\\laoban'},
    startup:'automatic',stopTimeoutMs:1000
};
const ok=<T>(result:ErrorsOr<T>):T=>{
    assert.ok(!isErrors(result),JSON.stringify(result));
    return result.value;
};
const error=(result:ErrorsOr<unknown>,pattern:RegExp)=>{
    assert.ok(isErrors(result),JSON.stringify(result));
    assert.match(result.errors.join('\n'),pattern);
};
async function fixture(t:TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban winsw '));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const source=join(root,'WinSW.exe'),directory=join(root,'services'),deployed=join(directory,'service-worker-one');
    const executable=join(deployed,'service.exe');
    await writeFile(source,'test binary');
    let clock=0,service:WindowsService|undefined,completion:WindowsService|undefined;
    let completeOnSleep=false,block=false,fail:WinSwCommand|undefined;
    const calls:{exe:string;command:WinSwCommand;timeout:number}[]=[];
    const host:WinSwHost={
        query:async()=>service,
        command:async(exe,command,timeout)=>{
            calls.push({exe,command,timeout});
            if(fail===command)throw Error('simulated command failure');
            const xml=await readFile(join(deployed,'service.xml'),'utf8');
            if(!/<description>[^<]+<\/description>/.test(xml))throw Error('<description> is missing in configuration XML');
            if(command==='install'){
                service={state:'stopped',pathName:'"'+executable+'"'};return;
            }
            if(command==='uninstall'){service=undefined;return;}
            service={state:command==='start'?'starting':'stopping',pathName:'"'+executable+'"'};
            completion={...service,state:command==='start'?'running':'stopped'};
            completeOnSleep=!block;
        },
        now:()=>clock,
        sleep:async ms=>{clock+=ms;if(completeOnSleep){service=completion;completeOnSleep=false;}}
    };
    const settings={directory,wrapperExecutable:source};
    return {manager:createWinSwServiceManager(settings,host),settings,host,calls,root,deployed,executable,
        setService:(next:WindowsService|undefined)=>{service=next;},
        setBlock:(next:boolean)=>{block=next;},setFail:(next:WinSwCommand)=>{fail=next;},
        elapsed:()=>clock};
}
test('install, start, stop, restart and uninstall use the deployed binary and confirm native states',async t=>{
    const f=await fixture(t),m=f.manager;
    assert.equal(ok(await m.status(definition.id)),'absent');
    ok(await m.install(definition));
    assert.equal(await readFile(f.executable,'utf8'),'test binary');
    assert.match(await readFile(join(f.deployed,'service.xml'),'utf8'),/<stoparguments>/);
    assert.equal(ok(await m.status(definition.id)),'stopped');
    ok(await m.start(definition.id));
    assert.equal(ok(await m.status(definition.id)),'running');
    ok(await m.start(definition.id)); // idempotent
    error(await m.uninstall(definition.id),/Stop the service/);
    ok(await restartService(m,definition.id));
    assert.equal(ok(await m.status(definition.id)),'running');
    ok(await m.stop(definition.id));ok(await m.stop(definition.id));
    await writeFile(join(f.deployed,'logs','service.out.log'),'job log');
    ok(await m.uninstall(definition.id));
    assert.equal(ok(await m.status(definition.id)),'absent');
    assert.equal(await readFile(join(f.deployed,'logs','service.out.log'),'utf8'),'job log');
    ok(await m.uninstall(definition.id));
    assert.deepEqual(f.calls.map(c=>c.command),['install','start','stop','start','stop','uninstall']);
    assert.ok(f.calls.every(c=>c.exe===f.executable&&c.timeout>0));
    // A new manager can reinstall the same retained definition.
    ok(await createWinSwServiceManager(f.settings,f.host).install(definition));
    error(await m.install(definition),/already installed/);
    ok(await m.uninstall(definition.id));
    error(await m.install({...definition,displayName:'changed'}),/deployment differs/);
});
test('stop deadline does not force-kill or subsequently start a service',async t=>{
    const f=await fixture(t),m=f.manager;
    ok(await m.install(definition));ok(await m.start(definition.id));
    f.setBlock(true);
    const before=f.elapsed();
    error(await restartService(m,definition.id),/Timed out/);
    assert.equal(f.elapsed()-before,1000);
    assert.equal(ok(await m.status(definition.id)),'stopping');
    error(await m.stop(definition.id),/Timed out/);
    assert.deepEqual(f.calls.map(c=>c.command),['install','start','stop']);
    assert.equal(f.calls[2]?.timeout,1000);
    error(await m.start(definition.id),/stopping/);
});
test('start deadline does not report a pending service as running',async t=>{
    const f=await fixture(t),m=f.manager;
    ok(await m.install(definition));f.setBlock(true);
    error(await m.start(definition.id),/Timed out/);
    assert.equal(ok(await m.status(definition.id)),'starting');
    error(await m.start(definition.id),/Timed out/);
    assert.deepEqual(f.calls.map(c=>c.command),['install','start']);
});
test('foreign service and invalid id cannot be managed even when they have a matching name',async t=>{
    const f=await fixture(t),m=f.manager;
    f.setService({state:'stopped',pathName:'C:\\someone-else.exe'});
    for(const operation of [m.status,m.start,m.stop,m.uninstall])error(await operation(definition.id),/another executable/);
    error(await m.install(definition),/another executable/);
    error(await m.status('../outside'),/Invalid Windows service ID/);
    assert.equal(f.calls.length,0);
    assert.deepEqual(await readdir(f.root),['WinSW.exe']);
});
test('a failed install retains deployment; invalid configuration and tampering cannot execute it',async t=>{
    const f=await fixture(t),m=f.manager;
    const {gracefulStop,...noStop}=definition;
    error(await m.install(noStop),/graceful stop/);
    assert.equal(f.calls.length,0);
    f.setFail('install');
    error(await m.install(definition),/simulated command failure/);
    assert.equal(await readFile(f.executable,'utf8'),'test binary');
    f.setService({state:'stopped',pathName:f.executable});
    await writeFile(join(f.deployed,'service.xml'),'<service/>');
    error(await m.start(definition.id),/recorded definition/);
    error(await m.uninstall(definition.id),/recorded definition/);
    assert.deepEqual(f.calls.map(c=>c.command),['install']);
});
test('retry repairs only the missing description in an absent service deployment',async t=>{
    const f=await fixture(t),m=f.manager,path=join(f.deployed,'service.xml');
    ok(await m.install(definition));ok(await m.uninstall(definition.id));
    const expected=renderWinSwXml(definition),legacy=expected.replace(/^  <description>.*<\/description>\n/m,'');
    await writeFile(path,legacy);
    const record=await readFile(join(f.deployed,'definition.json'));
    const log=join(f.deployed,'logs','old.log');await writeFile(log,'retained evidence');
    error(await m.install({...definition,displayName:'different'}),/deployment differs/);
    assert.equal(await readFile(path,'utf8'),legacy);
    ok(await m.install(definition));
    assert.equal(await readFile(path,'utf8'),expected);
    assert.deepEqual(await readFile(join(f.deployed,'definition.json')),record);
    assert.equal(await readFile(log,'utf8'),'retained evidence');
    assert.equal(await readFile(f.executable,'utf8'),'test binary');
    ok(await m.start(definition.id));
});
test('a stopped owned service can retry with the exact legacy XML; active or altered XML is not repaired',async t=>{
    const f=await fixture(t),m=f.manager,path=join(f.deployed,'service.xml');
    ok(await m.install(definition));
    const legacy=renderWinSwXml(definition).replace(/^  <description>.*<\/description>\n/m,'');
    await writeFile(path,legacy);
    error(await m.install(definition),/already installed/);
    f.setService({state:'running',pathName:f.executable});
    error(await m.start(definition.id),/recorded definition/);
    error(await m.stop(definition.id),/recorded definition/);
    assert.equal(await readFile(path,'utf8'),legacy);
    f.setService({state:'stopped',pathName:f.executable});
    ok(await m.start(definition.id));
    assert.equal(await readFile(path,'utf8'),renderWinSwXml(definition));
    ok(await m.stop(definition.id));
    await writeFile(path,legacy);
    ok(await m.uninstall(definition.id));
    assert.equal(await readFile(path,'utf8'),renderWinSwXml(definition));
    const altered=legacy.replace('C:\\node.exe','C:\\other.exe');
    await writeFile(path,altered);
    error(await m.install(definition),/recorded definition/);
    assert.equal(await readFile(path,'utf8'),altered);
    assert.deepEqual(f.calls.map(c=>c.command),['install','start','stop','uninstall']);
});
test('native query failures are errors, not absence or permission to deploy',async t=>{
    const f=await fixture(t);
    const m=createWinSwServiceManager(f.settings,{...f.host,query:async()=>{throw Error('Access denied');}});
    error(await m.status(definition.id),/Access denied/);
    error(await m.install(definition),/Access denied/);
    assert.equal(f.calls.length,0);
});
test('successful command exit alone cannot prove installation or uninstallation',async t=>{
    const f=await fixture(t);
    const noEffect=createWinSwServiceManager(f.settings,{...f.host,command:async()=>{}});
    error(await noEffect.install(definition),/disappeared/);
    assert.equal(ok(await noEffect.status(definition.id)),'absent');
    ok(await f.manager.install(definition));
    const before=f.elapsed();
    error(await noEffect.uninstall(definition.id),/Timed out/);
    assert.equal(f.elapsed()-before,30_000);
    assert.equal(ok(await f.manager.status(definition.id)),'stopped');
    assert.equal(await readFile(f.executable,'utf8'),'test binary');
});
test('command failure while stopping prevents restart even when SCM still reports running',async t=>{
    const f=await fixture(t),m=f.manager;
    ok(await m.install(definition));ok(await m.start(definition.id));
    f.setFail('stop');
    error(await restartService(m,definition.id),/simulated command failure/);
    assert.equal(ok(await m.status(definition.id)),'running');
    assert.deepEqual(f.calls.map(c=>c.command),['install','start','stop']);
});
test('SCM executable with extra arguments cannot be mistaken for the deployed bundled wrapper',async t=>{
    const f=await fixture(t);
    f.setService({state:'running',pathName:'"'+f.executable+'" --unexpected'});
    error(await f.manager.status(definition.id),/another executable/);
    error(await f.manager.stop(definition.id),/another executable/);
    assert.equal(f.calls.length,0);
});
test('native adapter reports unsupported host without attempting to deploy',{skip:process.platform==='win32'},async t=>{
    const f=await fixture(t);
    const native=createWinSwServiceManager(f.settings);
    error(await native.status(definition.id),/requires Windows/);
    error(await native.install(definition),/requires Windows/);
    assert.deepEqual(await readdir(f.root),['WinSW.exe']);
});
