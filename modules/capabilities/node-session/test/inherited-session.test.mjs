import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,readdir,readFile,rm,stat,rename,writeFile} from 'node:fs/promises';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
const require=createRequire(import.meta.url);
const {runSession,defaultSessionRecording,sessionInstanceId,sessionEnvironment,inheritedSession}=require('@laoban/session');
const {sessionLogPath}=require('../src');
const {renameLocalFile}=require('@laoban/filesystem-local');
const {localSessionStore,localInstanceLogStore}=require('../src/index');
const outcome={commands:{value:{succeeded:true}},evidence:[]};
const read=async p=>JSON.parse(await readFile(p,'utf8'));
test('all recording combinations inherit without overwriting root documents; inactive and missing parents rejected',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-joined-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const store=localSessionStore(root);
    for(let mask=0;mask<16;mask++){
        const flags=Object.fromEntries(Object.keys(defaultSessionRecording).map((k,i)=>[k,!!(mask&(1<<i))]));
        let parent;
        const result=await runSession(store,flags,{root:true},{root:true},async s=>{
            parent=inheritedSession(sessionEnvironment(s,root,'root-task'));
            assert.equal(parent.session,s.id);
            const child=await runSession(localSessionStore(root),flags,{child:true},{child:true},async nested=>{
                assert.equal(nested.id,s.id);assert.equal(nested.rootCommand,'publish');
                assert.notEqual(sessionInstanceId(nested,'task'),'task');
                assert.match(sessionLogPath(nested,'logs/module-a/leaf.log'),/logs\/module-a\/~v-.*-leaf.log/);
                await nested.event({child:true});return outcome;
            },undefined,'check',{parent});
            assert.equal(child.value.succeeded,true);await s.event({root:true});
            // Child cannot finalise the root.
            await assert.rejects(stat(join(root,s.id,'result.json')));
            return outcome;
        },undefined,'publish');
        assert.equal(result.value.succeeded,true);
        const rootDir=join(root,result.value.session),nested=join(rootDir,'invocations');
        const [id]=await readdir(nested);const dir=join(nested,id);
        assert.deepEqual((await readdir(dir)).sort(),[['metadata','invocation.json'],['plan','plan.json'],['events','events.jsonl'],['result','result.json']].filter(([key])=>flags[key]).map(([,name])=>name).sort());
        if(flags.metadata){assert.equal((await read(join(rootDir,'session.json'))).invocation.root,true);assert.equal((await read(join(dir,'invocation.json'))).invocation.child,true);}
        if(flags.result)assert.equal((await read(join(rootDir,'result.json'))).succeeded,true);
        const stale=await runSession(store,flags,{},{},async()=>{assert.fail('stale parent dispatched');},undefined,'check',{parent});
        assert.ok(stale.errors);
        if(flags.result){
            await store.activate(result.value.session); // simulate leftover marker
            const completed=await runSession(store,flags,{},{},async()=>{assert.fail('completed parent dispatched');},undefined,'check',{parent});
            assert.match(completed.errors[0],/already completed/);
            await store.deactivate(result.value.session);
        }
    }
    const unknown=await runSession(store,defaultSessionRecording,{},{},async()=>{assert.fail('unknown parent dispatched');},undefined,'check',{parent:{session:'2026-12-24-001-missing',rootCommand:'publish',parentInstance:'x'}});
    assert.ok(unknown.errors);assert.equal((await readdir(root)).length,16);
});
test('parallel independent adapters project all completed logs once, then next session resets projection',async t=>{
    const base=await mkdtemp(join(tmpdir(),'laoban-projection-'));t.after(()=>rm(base,{recursive:true,force:true}));
    const root=join(base,'sessions'),dir=join(base,'module');await mkdir(dir);
    const sessions=localSessionStore(root),id=await sessions.allocate('parent');
    const adapters=Array.from({length:8},()=>localInstanceLogStore(root,renameLocalFile));
    await Promise.all(adapters.map(async (store,i)=>{
        const path='logs/module-a/'+i+'.log',log=await store.acquire(id,path);
        await log.write(Buffer.from(i+'\n'));await log.close();await store.project(id,path,dir);
    }));
    assert.deepEqual((await readFile(join(dir,'.log'),'utf8')).trim().split(/\r?\n/).sort(),adapters.map((_,i)=>String(i)));
    const next=await sessions.allocate('next'),log=await adapters[0].acquire(next,'logs/module-a/new.log');
    await log.write(Buffer.from('new'));await log.close();await adapters[0].project(next,'logs/module-a/new.log',dir);
    assert.equal(await readFile(join(dir,'.log'),'utf8'),'new');
});
test('failure closing membership is recorded as evidence failure, not a successful session',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-close-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const native=localSessionStore(root);let failed=false;
    const store={...native,deactivate:async id=>{
        if(!failed){failed=true;throw Error('fixture marker removal failure');}
        await native.deactivate(id);
    }};
    const result=await runSession(store,defaultSessionRecording,{},{},async()=>outcome);
    assert.equal(result.value.succeeded,false);
    const doc=await read(join(root,result.value.session,'result.json'));
    assert.equal(doc.commandsSucceeded,true);assert.equal(doc.evidenceSucceeded,false);assert.equal(doc.succeeded,false);
    assert.match(doc.evidence[0],/fixture marker removal failure/);
    await assert.rejects(stat(join(root,result.value.session,'.active')));
});

test('transient Windows projection rename failure preserves the old log until atomic replacement; permanent failure is reported',async t=>{
    const base=await mkdtemp(join(tmpdir(),'laoban-projection-retry-'));t.after(()=>rm(base,{recursive:true,force:true}));
    const root=join(base,'sessions'),dir=join(base,'module'),dest=join(dir,'.log');await mkdir(dir);
    await writeFile(dest,'previous session');
    const {createLocalRename}=require('@laoban/filesystem-local');
    const sessions=localSessionStore(root),id=await sessions.allocate('retry');
    let attempts=0,permanent=false;
    const delays=[];
    const publication=createLocalRename('win32',async(from,to)=>{
        if(basename(to)==='.log'){
            attempts++;
            if(permanent||attempts<=2)throw Object.assign(Error('locked projection'),{code:'EPERM'});
        }
        await rename(from,to);
    },async ms=>{
        delays.push(ms);
        assert.equal(await readFile(dest,'utf8'),permanent?'first log':'previous session');
    });
    const store=localInstanceLogStore(root,publication);
    const path='logs/module-a/first.log',log=await store.acquire(id,path);
    await log.write(Buffer.from('first log'));await log.close();await store.project(id,path,dir);
    assert.equal(await readFile(dest,'utf8'),'first log');
    assert.equal(attempts,3);assert.deepEqual(delays,[25,50]);
    const path2='logs/module-a/second.log',log2=await store.acquire(id,path2);
    await log2.write(Buffer.from('second log'));await log2.close();permanent=true;
    await assert.rejects(store.project(id,path2,dir),{code:'EPERM'});
    assert.equal(attempts,10);assert.equal(await readFile(dest,'utf8'),'first log');
    assert.equal(await readFile(join(root,id,path2),'utf8'),'second log');
    assert.deepEqual(await readdir(dir),['.log']);
    // The ready reference was retained: a later successful projection converges.
    permanent=false;
    const path3='logs/module-a/third.log',log3=await store.acquire(id,path3);
    await log3.write(Buffer.from('third log'));await log3.close();await store.project(id,path3,dir);
    assert.equal(await readFile(dest,'utf8'),'first logsecond logthird log');
});
