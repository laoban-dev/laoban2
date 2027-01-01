import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,rename,readFile,writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {errors,value} from '@laoban/errors';
import {generateManagementKeys,evidenceCodec,filesystemManagerStore,signManagementRequest,runManager,requestManagerStop,recordWorkerExit,definition,installMachine,startMachine,uninstallMachine,runWorkerRelease} from '../src';
import type {Machine,ManagerAccess} from '../src';

async function fixture(t:import('node:test').TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-manager-loop-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const management=join(root,'shared'),privateKey=join(root,'private.pem'),publicKey=join(root,'public.pem');
    await generateManagementKeys(privateKey,publicKey);
    const m:Machine={root,config:join(root,'manager.json'),name:'worker1',management,communication:join(root,'execution'),
        node:process.execPath,npmCli:join(root,'npm'),git:join(root,'git'),winsw:join(root,'winsw'),
        managerEntry:join(root,'entry'),managerVersion:'1.0.0',managementPublicKey:publicKey,evidencePrivateKey:privateKey,
        workerConfig:join(root,'worker.json'),workerAccount:'NetworkService'};
    const state={version:'2.2.1',desiredRunning:false,pending:{previous:'2.2.0',target:'2.2.1',wasRunning:true}};
    await writeFile(join(root,'state.json'),JSON.stringify(state));
    let owned=false,offline=false,attempts=0;
    const access:ManagerAccess={
        rename:async(a,b)=>{if(offline&&b.startsWith(management))throw Error('simulated share outage');await rename(a,b);},
        acquireOwnership:async()=>{if(owned)throw Error('already owned');owned=true;return async()=>{owned=false;};},
        workerStore:async()=>{throw Error('no execution share');},
        serviceManager:()=>({install:async()=>value(undefined),uninstall:async()=>value(undefined),
            start:async()=>value(undefined),status:async()=>value('running'),
            stop:async()=>{attempts++;return errors('simulated drain failure');}})
    };
    const store=filesystemManagerStore(management,rename,await evidenceCodec(publicKey));
    const request=async(action:'stop'|'diagnostics')=>signManagementRequest({id:randomUUID(),worker:m.name,action,issuedAt:Date.now()},privateKey);
    return {m,access,store,request,offline:(v:boolean)=>{offline=v;},attempts:()=>attempts,state};
}
async function until<T>(read:()=>Promise<T|undefined>):Promise<T>{
    const end=Date.now()+12_000;
    for(;;){
        const current=await read();if(current!==undefined)return current;
        if(Date.now()>=end)throw Error('timed out waiting for manager observation');
        await sleep(50);
    }
}
test('manager loop retains interrupted upgrade, resumes share publication, rejects duplicate owner and serves diagnostics',async t=>{
    const f=await fixture(t),reports:string[]=[];
    f.offline(true);
    const running=runManager(f.m,f.access,e=>reports.push(e));
    try{
        await until(async()=>reports.some(e=>e.includes('share outage'))?true:undefined);
        await assert.rejects(runManager(f.m,f.access,()=>{}),/already owned/);
        f.offline(false);
        await until(async()=>(await f.store.managers())[0]);
        const diagnostic=await f.request('diagnostics'),stop=await f.request('stop');
        await f.store.submit(diagnostic);await f.store.submit(stop);
        const result=await until(()=>f.store.result(f.m.name,diagnostic.id));
        assert.equal(result.status,'succeeded');assert.match(result.message,/rollback pending/);
        const blocked=await until(()=>f.store.result(f.m.name,stop.id));
        assert.equal(blocked.status,'failed');assert.match(blocked.message,/recovery is pending/);
        assert.deepEqual(JSON.parse(await readFile(join(f.m.root,'state.json'),'utf8')),f.state);
        assert.ok(f.attempts()>0);
    }finally{await requestManagerStop(f.m,f.access);await running;}
});
test('worker failure recovery rotates only a witnessed registered child and retains the old cache',async t=>{
    const f=await fixture(t),run=join(f.m.root,'worker-run');
    await mkdir(run,{recursive:true});
    await writeFile(join(run,'old-cache-marker'),'retain');
    await assert.rejects(readFile(join(run,'cache-generation.json')),{code:'ENOENT'});
    assert.equal(await recordWorkerExit(f.m,f.access,1,'worker-a'),false);
    await writeFile(join(run,'ready.json'),JSON.stringify({id:'worker-a'}));
    assert.equal(await recordWorkerExit(f.m,f.access,0,'worker-a'),true);
    await assert.rejects(readFile(join(run,'cache-generation.json')),{code:'ENOENT'});
    assert.equal(await recordWorkerExit(f.m,f.access,1,'worker-a'),true);
    const generation=JSON.parse(await readFile(join(run,'cache-generation.json'),'utf8'));
    assert.match(generation.name,/^c[0-9a-f]{12}$/);
    assert.equal(await readFile(join(run,'old-cache-marker'),'utf8'),'retain');
    assert.equal(await recordWorkerExit(f.m,f.access,1,'worker-b'),false);
    assert.deepEqual(JSON.parse(await readFile(join(run,'cache-generation.json'),'utf8')),generation);
    assert.equal(definition(f.m,false).restartOnFailure,undefined);
    assert.ok(definition(f.m,true).restartOnFailure);
});

async function createRelease(m:Machine,version:string,source:string){
    const root=join(m.root,'releases',version,'node_modules','laoban');
    await mkdir(root,{recursive:true});
    await writeFile(join(root,'package.json'),JSON.stringify({name:'laoban',version,bin:{laoban:'entry.js'}}));
    await writeFile(join(root,'entry.js'),source);
}
test('bootstrap install resumes after partial service install and preserves selected version',async t=>{
    const f=await fixture(t),installed:string[]=[];
    await rm(join(f.m.root,'state.json'));
    await createRelease(f.m,'2.2.1','');
    let first=true;
    const access:ManagerAccess={...f.access,serviceManager:()=>({
        status:async id=>value(installed.includes(id)?'stopped':'absent'),
        install:async d=>{
            if(d.id.includes('manager')&&first){first=false;return errors('simulated install failure');}
            installed.push(d.id);return value(undefined);
        },uninstall:async()=>value(undefined),start:async()=>value(undefined),stop:async()=>value(undefined)
    })};
    await assert.rejects(installMachine(f.m,'2.2.1',access),/simulated install failure/);
    assert.deepEqual(installed,['laoban-worker-worker1']);
    await installMachine(f.m,'2.2.0',access);
    assert.deepEqual(installed,['laoban-worker-worker1','laoban-manager-worker1']);
    assert.deepEqual(JSON.parse(await readFile(join(f.m.root,'state.json'),'utf8')),{version:'2.2.1',desiredRunning:true});
});
test('an incomplete filesystem installation selects the new initial release only when services are quiescent',async t=>{
    const f=await fixture(t),m:Machine={...f.m,poolAccess:'windows',accessMode:'filesystem'};
    const old={version:'2.4.7',desiredRunning:true};
    const path=join(m.root,'state.json'),ready=join(m.root,'worker-run','ready.json');
    await createRelease(m,'2.4.7','old');
    await createRelease(m,'2.4.8','new');
    await writeFile(path,JSON.stringify(old));
    let active=false;
    const access:ManagerAccess={...f.access,serviceManager:()=>({
        status:async id=>value(id.includes('worker-')?'stopped':active?'running':'absent'),
        install:async()=>value(undefined),uninstall:async()=>value(undefined),
        start:async()=>value(undefined),stop:async()=>value(undefined)
    })};
    await assert.rejects(installMachine(m,'2.4.8',{...access,rename:async()=>{throw Error('simulated pointer write failure');}}),/pointer write failure/);
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),old);
    await installMachine(m,'2.4.8',access);
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{...old,version:'2.4.8'});
    await installMachine(m,'2.4.7',access);
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{...old,version:'2.4.8'});
    await writeFile(path,JSON.stringify(old));
    active=true;
    await installMachine(m,'2.4.8',access);
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),old);
    active=false;
    await writeFile(ready,JSON.stringify({id:'previously-verified'}));
    await installMachine(m,'2.4.8',access);
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),old);
    await rm(ready);
    const pending={...old,pending:{previous:'2.4.7',target:'2.4.8',wasRunning:true}};
    await writeFile(path,JSON.stringify(pending));
    await installMachine(m,'2.4.8',access);
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),pending);
    const stopped={...old,desiredRunning:false};
    await writeFile(path,JSON.stringify(stopped));
    await installMachine(m,'2.4.8',access);
    assert.deepEqual(JSON.parse(await readFile(path,'utf8')),stopped);
    assert.equal(await readFile(join(m.root,'releases','2.4.7','node_modules','laoban','entry.js'),'utf8'),'old');
});
test('managed launcher passes isolated generation only after registered child exit',async t=>{
    const f=await fixture(t);
    await writeFile(join(f.m.root,'state.json'),JSON.stringify({version:'2.2.1',desiredRunning:true}));
    // A small real child process observes the launch arguments and exits after
    // the test has witnessed a registration. No npm or Windows service needed.
    await createRelease(f.m,'2.2.1',`
        const fs=require('node:fs');
        fs.writeFileSync('args.json',JSON.stringify(process.argv.slice(2)));
        const timer=setInterval(()=>{if(fs.existsSync('exit-child')){clearInterval(timer);process.exit(1);}},20);
    `);
    const run=join(f.m.root,'worker-run'),first=runWorkerRelease(f.m,f.access);
    try{
        const args=await until(async()=>{
            try{return JSON.parse(await readFile(join(f.m.root,'args.json'),'utf8')) as string[];}catch{return undefined;}
        });
        const id=args[args.indexOf('--registration-id')+1];
        assert.ok(id);assert.equal(args.includes('--cache-directory'),false);
        await writeFile(join(run,'ready.json'),JSON.stringify({id}));
    }finally{await writeFile(join(f.m.root,'exit-child'),'');assert.equal(await first,1);}
    await rm(join(f.m.root,'exit-child'));await rm(join(f.m.root,'args.json'));
    const second=runWorkerRelease(f.m,f.access);
    try{
        const args=await until(async()=>{
            try{return JSON.parse(await readFile(join(f.m.root,'args.json'),'utf8')) as string[];}catch{return undefined;}
        });
        const generation=JSON.parse(await readFile(join(run,'cache-generation.json'),'utf8'));
        assert.equal(args[args.indexOf('--cache-directory')+1],join(run,generation.name));
    }finally{await writeFile(join(f.m.root,'exit-child'),'');assert.equal(await second,1);}
});

test('local machine mutations reject a non-administrator before staging releases or accessing services',async t=>{
    const f=await fixture(t),messages:string[]=[];
    const before=(await readdir(f.m.root,{recursive:true})).sort(),state=await readFile(join(f.m.root,'state.json'));
    const denied:ManagerAccess={...f.access,administrator:async()=>false,report:m=>messages.push(m),
        serviceManager:()=>{throw Error('must not access the service manager');}};
    for(const operation of [()=>installMachine(f.m,'2.2.1',denied),()=>startMachine(f.m,denied),()=>uninstallMachine(f.m,denied)]){
        messages.length=0;
        await assert.rejects(operation(),/requires administrator privileges.*No changes were made/);
        assert.deepEqual(messages,['Checking Windows administrator privileges','Windows administrator privileges: no']);
        assert.deepEqual((await readdir(f.m.root,{recursive:true})).sort(),before);
        assert.deepEqual(await readFile(join(f.m.root,'state.json')),state);
    }
});

test('manager startup surfaces filesystem diagnostics even if SCM never confirms Running',async t=>{
    const f=await fixture(t),access:ManagerAccess={...f.access,serviceManager:()=>({
        ...f.access.serviceManager({directory:f.m.root,wrapperExecutable:f.m.winsw,account:'LocalSystem'}),
        start:async()=>errors('SCM startup failed')
    })};
    await assert.rejects(startMachine(f.m,access),/SCM startup failed/);
    await writeFile(join(f.m.root,'manager-access.json'),JSON.stringify({ok:false,message:'manager service: share access denied'}));
    await assert.rejects(startMachine(f.m,access),/share access denied.*service start failed/);
});

test('managed Windows manager uses both authenticated channels and never accepts a local signature remotely',async t=>{
    const f=await fixture(t),m={...f.m,poolAccess:'windows' as const},privateDir=join(m.root,'manager-private');
    await mkdir(privateDir);
    const localKey=join(privateDir,'local-control-private.pem'),localPublic=join(privateDir,'local-control-public.pem');
    const localEvidence=join(privateDir,'local-evidence-private.pem'),localEvidencePublic=join(privateDir,'local-evidence-public.pem');
    await generateManagementKeys(localKey,localPublic);await generateManagementKeys(localEvidence,localEvidencePublic);
    const local=filesystemManagerStore(join(privateDir,'management'),rename,await evidenceCodec(localEvidencePublic));
    const reports:string[]=[];
    const running=runManager(m,f.access,e=>reports.push(e));
    try{
        await until(async()=>(await local.managers())[0]);
        await until(async()=>(await f.store.managers())[0]);
        const request=await signManagementRequest({id:randomUUID(),worker:m.name,action:'diagnostics',issuedAt:Date.now()},localKey);
        await local.submit(request);
        assert.equal((await until(()=>local.result(m.name,request.id))).status,'succeeded');
        // Distinct ID avoids conflating the two journals; the local key cannot authorise remote requests.
        const wrong=await signManagementRequest({...request,id:randomUUID()},localKey);
        await f.store.submit(wrong);
        await until(async()=>reports.some(e=>e.includes('Unauthenticated management request: '+wrong.id))?true:undefined);
        assert.equal(await f.store.result(m.name,wrong.id),undefined);
        const remote=await f.request('diagnostics');await f.store.submit(remote);
        assert.equal((await until(()=>f.store.result(m.name,remote.id))).status,'succeeded');
        const proof=JSON.parse(await readFile(join(m.root,'manager-ready.json'),'utf8'));
        assert.equal(proof.id,JSON.parse(await readFile(join(m.root,'manager-run.json'),'utf8')).id);
    }finally{await requestManagerStop(m,f.access);await running;}
});
