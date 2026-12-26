import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const {defaultSessionRecording,runSession,createInstanceRecorder,createSerial}=require('@laoban/session');

const {renameLocalFile}=require('@laoban/filesystem-local');
const {localSessionStore,localInstanceLogStore}=require('../src/index');
const {instanceLogPath,portableComponent,legacyInstanceLogPath,readableLogComponent,instanceLogName}=require('../src');

const value=value=>({value}),done=value({kind:'completed'}),summary={commands:{value:{succeeded:true},warnings:['work notice']},evidence:[]};
const bytes=s=>Buffer.from(s),text=async path=>readFile(path,'utf8'),json=async path=>JSON.parse(await text(path));
const session=(id,event=async()=>{})=>({id,event});
const request=(id,directory,exclusive=false)=>({id,path:instanceLogPath(id,'alpha','project'),directory,exclusive});
const payload=(sink,s,channel='stdout')=>sink({channel,content:bytes(s)});
const clock=()=>new Date('2026-01-02T03:04:05Z');
async function fixture(t){
    const parent=await mkdtemp(join(tmpdir(),'laoban-session-'));t.after(()=>rm(parent,{recursive:true,force:true}));
    const root=join(parent,'sessions'),directory=join(parent,'alpha');await mkdir(directory);
    return {root,directory,store:localSessionStore(root),logs:localInstanceLogStore(root,renameLocalFile),parent};
}
test('Haskell all 16 recording combinations, real allocation even with all off, preserved plan and warnings',async t=>{
    const {root,store}=await fixture(t);
    assert.deepEqual(defaultSessionRecording,{metadata:true,plan:false,events:false,result:true});
    const plan={nodes:['one'],edges:[]};
    for(let mask=0;mask<16;mask++){
        const flags=Object.fromEntries(Object.keys(defaultSessionRecording).map((key,i)=>[key,!!(mask&(1<<i))]));
        let calls=0;
        const result=(await runSession(store,flags,{name:'check'},plan,async s=>{
            calls++;await s.event({kind:'started'});await s.event({kind:'completed'});return summary;
        },clock)).value;
        assert.equal(calls,1);assert.equal(result.succeeded,true);assert.deepEqual(result.commands,summary.commands);
        const dir=join(root,result.session);
        assert.deepEqual((await readdir(dir)).sort(),[['metadata','session.json'],['plan','plan.json'],['events','events.jsonl'],['result','result.json']].filter(([key])=>flags[key]).map(([,f])=>f).sort());
        if(flags.plan)assert.deepEqual(await json(join(dir,'plan.json')),plan);
        if(flags.events)assert.deepEqual((await text(join(dir,'events.jsonl'))).trim().split('\n').map(JSON.parse),[{kind:'started'},{kind:'completed'}]);
        if(flags.result)assert.equal((await json(join(dir,'result.json'))).succeeded,true);
    }
});
test('Haskell concurrent allocations, concurrent append events, isolated sessions and write-once documents',async t=>{
    const {root,store}=await fixture(t);await assert.rejects(stat(root));
    const ids=await Promise.all(Array.from({length:40},()=>store.allocate()));assert.equal(new Set(ids).size,40);
    await Promise.all(ids.slice(0,2).flatMap(id=>Array.from({length:100},(_,i)=>store.appendEvent(id,{id,i}))));
    for(const id of ids.slice(0,2)){
        const events=(await text(join(root,id,'events.jsonl'))).trim().split('\n').map(JSON.parse);
        assert.deepEqual(events,Array.from({length:100},(_,i)=>({id,i})));
        await store.document(id,'plan.json',{old:true});await assert.rejects(store.document(id,'plan.json',{new:true}));
        assert.deepEqual(await json(join(root,id,'plan.json')),{old:true});
    }
});
test('Haskell initialisation prevents dispatch, finalisation failure and primary failure distinct',async()=>{
    for(const failed of ['allocate','session.json','plan.json','result.json']){
        let calls=0;
        const store={allocate:async()=>{if(failed==='allocate')throw Error('allocation');return 'id';},document:async(_,name)=>{if(failed===name)throw Error('publication');},appendEvent:async()=>{}};
        const result=await runSession(store,{metadata:true,plan:true,events:true,result:true},{},{},async()=>{
            calls++;return {commands:{errors:['primary failure'],warnings:['primary warning']},evidence:['independent failure']};
        });
        if(failed==='result.json'){
            assert.equal(calls,1);assert.equal(result.value.succeeded,false);
            assert.deepEqual(result.value.commands,{errors:['primary failure'],warnings:['primary warning']});
            assert.match(result.value.finalisation.errors[0],/publication/);assert.deepEqual(result.value.evidence,['independent failure']);
        }else{assert.equal(calls,0);assert.ok(result.errors);}
    }
});
test('Haskell incomplete session on unexpected exception and explicit unsuccessful evidence result',async t=>{
    const {root,store}=await fixture(t);
    await assert.rejects(runSession(store,defaultSessionRecording,{},{},async()=>{throw Error('interrupted');}),/interrupted/);
    const [id]=await readdir(root);await assert.rejects(stat(join(root,id,'result.json')));
    const r=(await runSession(store,defaultSessionRecording,{},{},async()=>({...summary,evidence:['disk full']}))).value;
    assert.equal(r.succeeded,false);
    const doc=await json(join(root,r.session,'result.json'));assert.equal(doc.commandsSucceeded,true);assert.equal(doc.evidenceSucceeded,false);assert.equal(doc.succeeded,false);
});
test('Haskell portable distinct identities, write-once combined raw bytes and replay, interruption preserves partial log',async t=>{
    const {root,directory,store,logs}=await fixture(t),id=await store.allocate(),output=[];
    const names=['@laoban/errors','@laoban/cli','a/b','a.b','a%2eb','A','a','CON','é','中','../escape','x'.repeat(600)];
    assert.equal(new Set(names.map(portableComponent)).size,names.length);
    assert.equal(legacyInstanceLogPath('run','@laoban/errors','@laoban/laoban2'),'logs/module-id-%40laoban%2ferrors/id-run.log');
    assert.equal(instanceLogPath('run','@laoban/errors','@laoban/laoban2'),'logs/module-@laoban_errors/~i-run.log');
    const recorder=createInstanceRecorder(logs,b=>{output.push(Buffer.from(b));});
    for(const name of names){
        const req=request(name,directory);
        const data=Buffer.from(name+' ✔\n');
        const result=await recorder.run(session(id),req,async sink=>{
            for(const byte of data)await sink({channel:'stdout',content:Buffer.from([byte])});
            await payload(sink,'diagnostic\n','stderr');return done;
        });
        assert.deepEqual(result,{command:done,evidence:[]});
        assert.equal(await text(join(root,id,req.path)),name+' ✔\ndiagnostic\n');
        await assert.rejects(logs.acquire(id,req.path));
    }
    assert.equal(Buffer.concat(output).toString(),names.map(n=>n+' ✔\ndiagnostic\n').join(''));
    const req=request('interrupted',directory);
    await assert.rejects(recorder.run(session(id),req,async sink=>{await payload(sink,'before exception');throw Error('interrupted');}));
    assert.equal(await text(join(root,id,req.path)),'before exception');
});
test('Haskell concurrent whole projections, missing source preserves previous log, aliases shared, next session resets independently',async t=>{
    const {root,parent,directory,store,logs}=await fixture(t),id=await store.allocate(),other=join(parent,'beta');
    await mkdir(other);await writeFile(join(directory,'.log'),'old');await writeFile(join(other,'.log'),'leave me');
    await assert.rejects(logs.project(id,'logs/missing',directory));assert.equal(await text(join(directory,'.log')),'old');
    const paths=Array.from({length:20},(_,i)=>instanceLogPath(String(i),'alpha','project'));
    for(const [i,path] of paths.entries()){const log=await logs.acquire(id,path);await log.write(bytes(i+'\n'));await log.close();}
    await Promise.all(paths.map(path=>logs.project(id,path,directory)));
    assert.deepEqual((await text(join(directory,'.log'))).trim().split('\n').map(Number).sort((a,b)=>a-b),paths.map((_,i)=>i));
    assert.equal(await text(join(other,'.log')),'leave me');
    const next=await store.allocate(),path=paths[0],log=await logs.acquire(next,path);await log.write(bytes('new\n'));await log.close();
    await logs.project(next,path,directory);await logs.project(next,path,join(directory,'..','alpha'));
    assert.equal(await text(join(directory,'.log')),'new\nnew\n');await logs.project(next,path,other);
    assert.equal(await text(join(other,'.log')),'new\n');
    await assert.rejects(logs.acquire(id,'../../outside'));await assert.rejects(logs.acquire('../escape',path));
});
test('Haskell acquisition failures prevent dispatch; write, close, events, projection and replay failures independent of exit code',async()=>{
    let called=0;
    const denied=createInstanceRecorder({acquire:async()=>{throw Error('denied');}},()=>{});
    const result=await denied.run(session('id'),request('a','dir'),async()=>{called++;return done;});
    assert.equal(called,0);assert.ok(result.command.errors);assert.match(result.evidence[0],/denied/);
    const attempts=[];
    const bad=label=>async()=>{attempts.push(label);throw Error(label);};
    const recorder=createInstanceRecorder({acquire:async()=>({write:bad('write'),close:bad('close'),replay:bad('replay')}),project:bad('projection')},()=>{});
    const exit=value({kind:'exited',code:7});
    const recorded=await recorder.run(session('id',bad('event')),request('b','dir'),async sink=>{await payload(sink,'data');return exit;});
    assert.deepEqual(recorded.command,exit);assert.equal(recorded.evidence.length,6);
    assert.deepEqual(attempts.sort(),['close','event','event','projection','replay','write']);
});
test('runtime exclusive streams immediately; ordinary replay waits for close; concurrent replay has no interleaving',async t=>{
    const {directory,store,logs}=await fixture(t),id=await store.allocate(),out=[];
    const recorder=createInstanceRecorder(logs,async b=>{await Promise.resolve();out.push(Buffer.from(b).toString());});
    await recorder.run(session(id),request('exclusive',directory,true),async sink=>{
        await payload(sink,'live');assert.deepEqual(out,['live']);return done;
    });
    assert.deepEqual(out,['live']);
    let release;const gate=new Promise(r=>release=r);let started=0;
    let bothResolve;const both=new Promise(r=>bothResolve=r);
    const runs=['a','b'].map(name=>recorder.run(session(id),request(name,directory),async sink=>{
        await payload(sink,name.repeat(150000));if(++started===2)bothResolve();await gate;return done;
    }));
    await both;assert.deepEqual(out,['live']);release();await Promise.all(runs);
    const all=out.slice(1).join('');assert.ok(all==='a'.repeat(150000)+'b'.repeat(150000)||all==='b'.repeat(150000)+'a'.repeat(150000));
});
test('serial queue continues after a rejected publication',async()=>{
    const serial=createSerial(),observed=[];
    const failed=serial.run(async()=>{observed.push(1);throw Error('fail');});
    const next=serial.run(async()=>{observed.push(2);return 3;});
    await assert.rejects(failed);assert.equal(await next,3);assert.deepEqual(observed,[1,2]);
});

test('separate serial factories do not share pending work', {timeout:5000},async()=>{
    const first=createSerial(),second=createSerial();
    let release;const gate=new Promise(resolve=>release=resolve);
    const pending=first.run(async()=>{await gate;return 1;});
    try{assert.equal(await second.run(async()=>2),2);}
    finally{release();}
    assert.equal(await pending,1);
});

test('readable session allocation shares a UTC daily counter across commands, ignores legacy IDs and resets on next day',async t=>{
    const {root}=await fixture(t);
    const date=new Date('2026-12-24T23:59:59Z'),store=localSessionStore(root,()=>date);
    await mkdir(root);await mkdir(join(root,'2026-12-24T09-00-00-001-abc'));
    await mkdir(join(root,'2026-12-23-999-compile'));await mkdir(join(root,'2026-12-24-009-test'));
    assert.equal(await store.allocate('compile'),'2026-12-24-010-compile');
    assert.equal(await store.allocate('checkNext'),'2026-12-24-011-checkNext');
    assert.equal(await store.allocate('../unsafe name:'),'2026-12-24-012-unsafe-name');
    assert.equal(await store.allocate('test',new Date('2026-12-25T00:00:00Z')),'2026-12-25-001-test');
    await mkdir(join(root,'2026-12-24-999-compile'));assert.equal(await store.allocate('test'),'2026-12-24-1000-test');
    assert.ok(!(await readdir(root)).includes('.allocate.lock'));
    await writeFile(join(root,'.allocate.lock'),'old lock');
    assert.equal(await store.allocate('check'),'2026-12-24-1001-check');
    assert.equal(await text(join(root,'.allocate.lock')),'old lock');
});
test('separate local session adapters concurrently allocate distinct complete session IDs',async t=>{
    const {root}=await fixture(t);const now=()=>new Date('2026-12-24T10:00:00Z');
    const a=localSessionStore(root,now),b=localSessionStore(root,now);
    const ids=await Promise.all(Array.from({length:30},(_,i)=>(i%2?a:b).allocate(i%2?'compile':'test')));
    assert.equal(new Set(ids).size,30);
    assert.deepEqual((await readdir(root)).sort(),ids.sort());
});

test('readable log paths keep scoped names, disambiguate slash/underscore and remain portable',()=>{
    const names=['@laoban/errors','@laoban_errors','a/b','a_b','a//b','a__b','a~5fb','A','a','CON','é','../escape','trail.','trail ','','x'.repeat(600)];
    const encoded=names.map(readableLogComponent);
    assert.equal(new Set(encoded.map(s=>s.toLowerCase())).size,names.length);
    assert.equal(readableLogComponent('@laoban/laoban2'),'@laoban_laoban2');
    assert.ok(encoded.every(s=>s.length<=120&&!/[<>:"/\\|?*\x00-\x1f]/.test(s)&&!/[. ]$/.test(s)));
    const label={script:'compile',step:1,group:2};
    assert.equal(instanceLogPath('opaque',null,'@laoban/laoban2',label),'logs/project-@laoban_laoban2/compile-step-001-group-002.log');
    assert.equal(instanceLogPath('opaque','@laoban/graph','@laoban/laoban2',label),'logs/module-@laoban_graph/compile-step-001-group-002.log');
    assert.notEqual(instanceLogName('opaque',label),instanceLogName('opaque',{...label,step:2}));
    assert.notEqual(instanceLogName('opaque',label),instanceLogName('opaque',{...label,group:3}));
    assert.throws(()=>instanceLogName('opaque',{...label,group:0}),/Invalid log/);
});

test('persisted naming keeps exact legacy and readable SHA-256 names at the length boundary',()=>{
    const {localLogPaths}=require('../src');
    const raw='x'.repeat(121),digest='79072a47bfaa54e6057a9ee21e0dea64b9edbfd160c4ccadbb657e64b6d22ee4';
    assert.equal(localLogPaths.portableComponent('x'.repeat(120)),'id-'+'x'.repeat(120));
    assert.equal(localLogPaths.readableLogComponent('x'.repeat(120)),'x'.repeat(120));
    assert.equal(localLogPaths.portableComponent(raw),'hash-'+digest);
    assert.equal(localLogPaths.readableLogComponent(raw),'~h-'+digest);
    assert.equal(localLogPaths.legacyInstanceLogPath(raw,raw,'unused'),'logs/module-hash-'+digest+'/hash-'+digest+'.log');
    assert.equal(localLogPaths.instanceLogPath(raw,raw,'unused'),'logs/module-~h-'+digest+'/~i-~h-'+digest+'.log');
    assert.equal(localLogPaths.sessionLogPath({invocationId:raw},'logs/module-a/run.log'),'logs/module-a/~v-~h-'+digest+'-run.log');
});

test('text-only output keeps BOM, streams split characters and flushes incomplete bytes independently',async()=>{
    const {decodeLocalOutput}=require('../src');
    const chunks=[],other=[];
    const a=decodeLocalOutput(s=>chunks.push(s)),b=decodeLocalOutput(s=>other.push(s));
    const raw=Buffer.from('\ufeff🧪日本語','utf8');
    for(const byte of raw)await a.write(Uint8Array.of(byte));
    await a.write(Uint8Array.of(0xc3,0x28));
    await a.write(Uint8Array.of(0xe2,0x82));
    await b.write(Uint8Array.of(0xe2));
    assert.equal(chunks.join(''),'\ufeff🧪日本語�(');
    b.flush();a.flush();
    assert.equal(chunks.join(''),'\ufeff🧪日本語�(�');
    assert.equal(other.join(''),'�');
});

test('record-only instance logs are still written and projected, without replaying or streaming console output',async()=>{
    const attempts=[],chunks=[];
    const recorder=createInstanceRecorder({acquire:async()=>({write:async bytes=>{chunks.push(Buffer.from(bytes));},close:async()=>{attempts.push('close');},replay:async()=>{assert.fail('no replay without console output');}}),
        project:async()=>{attempts.push('project');}});
    for(const exclusive of [true,false]){
        const result=await recorder.run(session('id'),request('quiet','dir',exclusive),async sink=>{await payload(sink,'full evidence\n');return done;});
        assert.deepEqual(result,{command:done,evidence:[]});
    }
    assert.equal(Buffer.concat(chunks).toString(),'full evidence\nfull evidence\n');
    assert.deepEqual(attempts,['close','project','close','project']);
});
