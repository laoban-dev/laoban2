import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,appendFile,readFile,rm,stat,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {observeExecution,statusRecord,decodeStatus,decodeProfile,createInstanceRecorder}=require('@laoban/session');
const {localObservationStore:createObservationStore,historyFileName,historyRelativePath}=require('../src/index');
const observationFiles=require('@laoban/filesystem-local');
const localObservationStore=root=>createObservationStore(root,{paths:observationFiles.nativePathOperations,inspect:observationFiles.inspectLocalPath,list:observationFiles.readLocalDirectoryEntries,readBytes:observationFiles.readLocalBinaryFile});
const {valueOrThrow:ok}=require('@laoban/errors');
const identity={session:'20261222-history1',instance:'g2/s1/module/alpha',invocation:'check',script:'test',step:1,directory:'modules/alpha',attribution:{project:'p',module:'alpha',component:'example'}};
const finishedAt='2026-12-22T11:15:00.000Z';
const done={value:{kind:'completed'}};
const outcomes=[
    {value:{kind:'exited',code:0},warnings:['notice']},
    {value:{kind:'exited',code:9},warnings:['notice']},
    done,{errors:['cannot start'],warnings:['warning']}
];
const expected=[
    [true,0,[],['notice']],[false,9,['Process exited with code 9'],['notice']],
    [true,null,[],[]],[false,null,['cannot start'],['warning']]
];
function harness(start=100,end=802,statusFailure=false,profileFailure=false){
    const trace=[],ticks=[start,end];
    const clock={monotonicNanoseconds:()=>{trace.push('tick');return ticks.shift();},currentTime:()=>{trace.push('wall');return new Date(finishedAt);}};
    const store={
        appendStatus:async r=>{trace.push(['status',r]);if(statusFailure)throw Error('status write failed');},
        appendProfile:async r=>{trace.push(['profile',r]);if(profileFailure)throw Error('profile write failed');}
    };
    const work=command=>async()=>{trace.push('work');return command;};
    return {trace,clock,store,work};
}
test('Haskell observeExecution: disabled is transparent; all outcomes and both independent append failures',async()=>{
    for(const [i,command] of outcomes.entries()){
        const disabled=harness();
        assert.deepEqual(await observeExecution(disabled.store,disabled.clock,false,identity,disabled.work(command)),{command,evidence:[]});
        assert.deepEqual(disabled.trace,['work']);
        for(const sf of [false,true])for(const pf of [false,true]){
            const h=harness(100,802,sf,pf);
            const result=await observeExecution(h.store,h.clock,true,identity,h.work(command));
            const [succeeded,exitCode,errors,warnings]=expected[i];
            const common={...identity,schemaVersion:1,finishedAt};
            assert.deepEqual(h.trace,['tick','work','tick','wall',['status',{...common,succeeded,exitCode,errors,warnings}],['profile',{...common,durationNs:702}]]);
            assert.equal(result.command,command);
            assert.equal(result.evidence.length,Number(sf)+Number(pf));
            if(sf)assert.match(result.evidence[0],/status write failed/);
            if(pf)assert.match(result.evidence.at(-1),/profile write failed/);
        }
    }
});
test('Haskell backwards clock does not publish invalid profile; unexpected interruption escapes',async()=>{
    const h=harness(100,99);
    const result=await observeExecution(h.store,h.clock,true,identity,h.work(done));
    assert.equal(result.command,done);assert.match(result.evidence[0],/clock moved backwards/);
    assert.deepEqual(h.trace.map(x=>Array.isArray(x)?x[0]:x),['tick','work','tick','wall','status']);
    const interrupted=harness();
    await assert.rejects(observeExecution(interrupted.store,interrupted.clock,true,identity,async()=>{throw Error('interrupted');}),/interrupted/);
    assert.deepEqual(interrupted.trace,['tick']);
});
test('clock failure is evidence failure, not a failed command',async()=>{
    const h=harness();
    const result=await observeExecution(h.store,{...h.clock,monotonicNanoseconds:()=>{throw Error('clock unavailable');}},true,identity,h.work(done));
    assert.equal(result.command,done);assert.equal(result.evidence.length,2);
    assert.deepEqual(h.trace.map(x=>Array.isArray(x)?x[0]:x),['work','wall','status']);
});
test('Haskell denied mandatory log acquisition never observes dispatch',async()=>{
    const h=harness();
    const recorder=createInstanceRecorder({acquire:async()=>{throw Error('denied');}},()=>{});
    const result=await recorder.run({id:identity.session,event:async()=>{}},{id:identity.instance,path:'log',directory:'.',exclusive:false},
        async()=> (await observeExecution(h.store,h.clock,true,identity,h.work(done))).command);
    assert.ok(result.command.errors);assert.deepEqual(h.trace,[]);
});
test('Haskell safe history buckets and flat schema decoding',()=>{
    for(const [path,name] of [['.','__root.jsonl'],['modules/alpha','modules__alpha.jsonl'],['modules/with spaces/nested','modules__with spaces__nested.jsonl'],
        ['../elsewhere','__external.jsonl'],['/outside','__external.jsonl'],['C:/outside','__external.jsonl'],['C:outside','__external.jsonl'],
        ['folder/../elsewhere','__external.jsonl'],['bad:name/thing','__other.jsonl'],['a'.repeat(210),'__other.jsonl'],['CON','__other.jsonl']])assert.equal(historyFileName(path),name,path);
    const s=statusRecord(identity,finishedAt,done);assert.deepEqual(ok(decodeStatus(s)),s);
    const p={...identity,schemaVersion:1,finishedAt,durationNs:42};assert.deepEqual(ok(decodeProfile(p)),p);
    const {attribution,...legacy}=s;assert.deepEqual(ok(decodeStatus(legacy)),legacy);
    for(const patch of [{schemaVersion:2},{exitCode:9},{errors:['bad']},{session:'../unsafe'},{finishedAt:'yesterday'},{warnings:'x'},{step:0},{attribution:{module:'alpha'}}])assert.ok(decodeStatus({...s,...patch}).errors,JSON.stringify(patch));
    for(const durationNs of [-1,1.5,Infinity,Number.MAX_SAFE_INTEGER+1])assert.ok(decodeProfile({...p,durationNs}).errors);
});
async function fixture(t){
    const parent=await mkdtemp(join(tmpdir(),'laoban-history-'));t.after(()=>rm(parent,{recursive:true,force:true}));
    const root=join(parent,'.laoban');return {root,store:localObservationStore(root)};
}
test('Haskell local storage: lazy creation, two concurrent in-process adapters, newline/Unicode and large records',async t=>{
    const {root,store}=await fixture(t),second=localObservationStore(root);
    assert.throws(()=>localObservationStore('relative'),/absolute/);
    assert.deepEqual(ok(await store.readStatus()),[]);assert.deepEqual(ok(await store.readProfile()),[]);
    await assert.rejects(stat(root),{code:'ENOENT'});
    await assert.rejects(observeExecution(store,harness().clock,true,identity,async()=>{throw Error('interrupt');}),/interrupt/);
    await assert.rejects(stat(root),{code:'ENOENT'});
    const all=Array.from({length:16},(_,i)=>({...identity,session:i%2?identity.session:'20261222-history2',instance:String(i)}));
    const command={value:{kind:'exited',code:0},warnings:['line one\nline two '+'x'.repeat(600000)+' ✔']};
    await Promise.all(all.map(async(i,n)=>{
        const adapter=n%2?store:second;
        await adapter.appendStatus(statusRecord(i,finishedAt,command));
        await adapter.appendProfile({...i,schemaVersion:1,finishedAt,durationNs:123456});
    }));
    const sort=rs=>[...rs].sort((a,b)=>Number(a.instance)-Number(b.instance));
    assert.deepEqual(sort(ok(await store.readStatus())),all.map(i=>statusRecord(i,finishedAt,command)));
    assert.deepEqual(sort(ok(await store.readProfile())),all.map(i=>({...i,schemaVersion:1,finishedAt,durationNs:123456})));
    const path=join(root,'status','by-module','modules','alpha.jsonl');
    assert.ok((await readFile(path,'utf8')).endsWith('\n'));
    assert.deepEqual(await readdir(join(root,'status','by-module','modules')),['alpha.jsonl']);
    assert.deepEqual(await readdir(join(root,'profile','by-module','modules')),['alpha.jsonl']);
    // Leftover locks from older releases no longer obstruct readers or writers.
    const staleLock=path+'.lock';
    await writeFile(staleLock,'old lock');
    const extra=statusRecord({...identity,instance:'after-lock'},finishedAt,done);
    await second.appendStatus(extra);
    assert.ok(ok(await store.readStatus()).some(r=>r.instance==='after-lock'));
    assert.equal(await readFile(staleLock,'utf8'),'old lock');
    const external={...identity,instance:'external',directory:'../outside'};
    const record=statusRecord(external,finishedAt,done);
    await store.appendStatus(record);
    assert.deepEqual(JSON.parse(await readFile(join(root,'status',historyRelativePath(record)),'utf8')),record);
    const obstructed={...identity,instance:'obstructed',directory:'obstructed'};
    await mkdir(join(root,'status','by-module','obstructed.jsonl'));
    const result=await observeExecution(store,harness().clock,true,obstructed,async()=>done);
    assert.equal(result.command,done);assert.match(result.evidence[0],/Append status history/);
    assert.ok(ok(await store.readProfile()).some(r=>r.instance==='obstructed'));
});
test('Haskell read histories: legacy flat and sharded, collisions, independent sources, corrupt/duplicate/version errors',async t=>{
    const {root,store}=await fixture(t);
    await mkdir(join(root,'status'),{recursive:true});await mkdir(join(root,'profile'));
    const {attribution,...noOwner}=identity;
    const r1=statusRecord({...identity,directory:'a/b'},finishedAt,done);
    const r2=statusRecord({...noOwner,session:'20261222-history2',directory:'a__b'},finishedAt,{errors:['bad']});
    const file=join(root,'status','a__b.jsonl'),pf=join(root,'profile','a__b.jsonl');
    const rows=(...rs)=>rs.map(r=>JSON.stringify(r)+'\n').join('');
    await writeFile(file,rows(r1,r2));await writeFile(join(root,'status','README.txt'),'ignored');
    assert.deepEqual(ok(await store.readStatus()),[r1,r2]);
    const r3=statusRecord({...identity,instance:'new',directory:'a/b'},finishedAt,done);
    await store.appendStatus(r3);
    assert.deepEqual(ok(await store.readStatus()).sort((a,b)=>a.instance.localeCompare(b.instance)||a.session.localeCompare(b.session)),[r1,r2,r3].sort((a,b)=>a.instance.localeCompare(b.instance)||a.session.localeCompare(b.session)));
    await appendFile(file,rows(r3));assert.match((await store.readStatus()).errors.join(' '),/Duplicate status observation/);
    await writeFile(file,rows(r1)+'{bad json}\n');await writeFile(join(root,'status','z.jsonl'),'{truncated');
    const malformed=(await store.readStatus()).errors.join(' ');
    assert.match(malformed,/a__b.jsonl:2:/);assert.match(malformed,/z.jsonl:1:/);
    await rm(join(root,'status','z.jsonl'));
    await writeFile(file,rows({...r1,schemaVersion:2}));assert.match((await store.readStatus()).errors.join(' '),/Unsupported observation schemaVersion 2/);
    await writeFile(file,rows({...r1,exitCode:9}));assert.match((await store.readStatus()).errors.join(' '),/Successful status/);
    const profile={...identity,schemaVersion:1,finishedAt,durationNs:0};
    await writeFile(pf,rows(profile));assert.deepEqual(ok(await store.readProfile()),[profile]);
    await writeFile(pf,rows({...profile,durationNs:-1}));assert.match((await store.readProfile()).errors.join(' '),/durationNs/);
});

test('separate sequential processes append large records to the same module files',async t=>{
    const {root,store}=await fixture(t);
    const script=`const {localObservationStore:createObservationStore}=require('./src/index');
const observationFiles=require('@laoban/filesystem-local');
const localObservationStore=root=>createObservationStore(root,{paths:observationFiles.nativePathOperations,inspect:observationFiles.inspectLocalPath,list:observationFiles.readLocalDirectoryEntries,readBytes:observationFiles.readLocalBinaryFile});
const root=process.argv[1],session=process.argv[2],store=localObservationStore(root);
(async()=>{for(let i=0;i<10;i++){
 const common={schemaVersion:1,session,instance:String(i),invocation:'check',script:'test',step:1,directory:'modules/alpha',finishedAt:'2026-12-22T11:15:00.000Z'};
 await store.appendStatus({...common,succeeded:true,exitCode:0,errors:[],warnings:['x'.repeat(80000)]});
 await store.appendProfile({...common,durationNs:i});
}})().catch(e=>{console.error(e);process.exitCode=1;});`;
    const child=session=>new Promise((resolve,reject)=>{
        const p=spawn(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),'-e',script,root,session],
            {cwd:fileURLToPath(new URL('..',import.meta.url)),stdio:['ignore','ignore','pipe']});
        let stderr='';p.stderr.on('data',b=>stderr+=b);p.on('error',reject);p.on('close',code=>code===0?resolve():reject(Error(stderr||String(code))));
    });
    await child('20261222-process1');await child('20261222-process2');
    const statuses=ok(await store.readStatus()),profiles=ok(await store.readProfile());
    assert.equal(statuses.length,20);assert.equal(profiles.length,20);
    assert.ok(statuses.every(s=>s.warnings[0].length===80000));
    assert.equal(new Set(statuses.map(s=>s.session+':'+s.instance)).size,20);
    assert.equal((await readFile(join(root,'status','by-module','modules','alpha.jsonl'),'utf8')).trim().split('\n').length,20);
    assert.equal((await readFile(join(root,'profile','by-module','modules','alpha.jsonl'),'utf8')).trim().split('\n').length,20);
});

test('owner directory, not working directory, selects one readable history file; workspace and project histories remain separate',async t=>{
    const {root,store}=await fixture(t);
    const moduleRecord=statusRecord({...identity,directory:'elsewhere',instance:'nested'},finishedAt,done);
    const rootRecord=statusRecord({...identity,directory:'.',instance:'root',attribution:{...identity.attribution,module:null}},finishedAt,done);
    const childRecord=statusRecord({...rootRecord,instance:'child',attribution:{...rootRecord.attribution,project:'child'}},finishedAt,done);
    await store.appendStatus(moduleRecord,'modules/alpha');
    await store.appendStatus({...moduleRecord,instance:'second',session:'2026-12-24-002-test',directory:'somewhere-else'},'modules/alpha');
    await store.appendStatus(rootRecord,'.');await store.appendStatus(childRecord,'child');
    assert.equal((await readFile(join(root,'status','by-module','modules','alpha.jsonl'),'utf8')).trim().split('\n').length,2);
    assert.deepEqual(JSON.parse(await readFile(join(root,'status','__workspace.jsonl'),'utf8')),rootRecord);
    assert.deepEqual(JSON.parse(await readFile(join(root,'status','by-project','child.jsonl'),'utf8')),childRecord);
    const paths=['a/b','a__b','a.jsonl/b','a','~root','.', 'CON','bad:name','../outside','é'].map(path=>historyRelativePath(moduleRecord,path));
    assert.equal(new Set(paths).size,paths.length);
    assert.ok(paths.every(path=>!path.includes('..')&&!path.includes(':')));
    assert.equal(ok(await store.readStatus()).length,4);
});
test('old session-sharded records remain readable and are never modified by new writes',async t=>{
    const {root,store}=await fixture(t);
    const r=statusRecord(identity,finishedAt,done);
    const directory=join(root,'status',identity.session);await mkdir(directory,{recursive:true});
    const file=join(directory,'modules__alpha.jsonl'),old=JSON.stringify(r)+'\n';await writeFile(file,old);
    const next={...r,session:'2026-12-24-001-check',instance:'new'};
    await store.appendStatus(next,'modules/alpha');
    const records=ok(await store.readStatus());
    assert.equal(records.length,2);assert.ok(records.some(x=>x.session===r.session));assert.deepEqual(records.find(x=>x.instance==='new'),next);
    assert.equal(await readFile(file,'utf8'),old);
    await writeFile(file,JSON.stringify(next)+'\n');assert.match((await store.readStatus()).errors.join(' '),/session does not match shard/);
});

test('independent processes atomically reserve distinct session directories',async t=>{
    const {root}=await fixture(t);
    const script=`const {localSessionStore}=require('./src/index');
const store=localSessionStore(process.argv[1],()=>new Date('2026-12-24T12:00:00Z'));
(async()=>{for(let i=0;i<8;i++)console.log(await store.allocate(process.argv[2]));})().catch(e=>{console.error(e);process.exitCode=1;});`;
    const child=command=>new Promise((resolve,reject)=>{
        const p=spawn(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),'-e',script,join(root,'sessions'),command],
            {cwd:fileURLToPath(new URL('..',import.meta.url)),stdio:['ignore','pipe','pipe']});
        let stdout='',stderr='';p.stdout.on('data',b=>stdout+=b);p.stderr.on('data',b=>stderr+=b);
        p.on('error',reject);p.on('close',code=>code===0?resolve(stdout.trim().split(/\r?\n/)):reject(Error(stderr||String(code))));
    });
    const ids=(await Promise.all([child('compile'),child('compile'),child('test')])).flat();
    assert.equal(new Set(ids).size,24);
    assert.deepEqual((await readdir(join(root,'sessions'))).sort(),ids.sort());
});

test('new observations preserve the actual readable log path; unsafe paths are rejected',()=>{
    const logPath='logs/module-@laoban_graph/compile-step-001-group-002.log';
    const status=statusRecord({...identity,logPath},finishedAt,done);
    assert.deepEqual(ok(decodeStatus(status)),status);
    assert.deepEqual(ok(decodeProfile({...identity,logPath,schemaVersion:1,finishedAt,durationNs:8})).logPath,logPath);
    for(const path of ['../file.log','logs/module-@laoban_graph/../file.log','C:/foo.log','logs/module-a/../x.log','logs/module-a/x.txt','logs/module-a./x.log'])
        assert.ok('errors' in decodeStatus({...status,logPath:path}),path);
});

test('workspace producers persist their measured monotonic interval and status identity; reject invalid intervals',async()=>{
    const id={...identity,attribution:{project:'p',module:null,component:null},workspaceStep:'["check",[],2]'};
    const h=harness(100.4,802.8);
    assert.deepEqual(await observeExecution(h.store,h.clock,true,id,h.work(done)),{command:done,evidence:[]});
    const status=h.trace.at(-2)[1],profile=h.trace.at(-1)[1];
    assert.equal(status.workspaceStep,id.workspaceStep);
    assert.equal(profile.startedNs,100);assert.equal(profile.durationNs,703);
    assert.deepEqual(ok(decodeStatus(status)),status);
    assert.deepEqual(ok(decodeProfile(profile)),profile);
    for(const change of [{startedNs:undefined},{startedNs:-1},{startedNs:1.2},{startedNs:Number.MAX_SAFE_INTEGER},
        {workspaceStep:undefined},{workspaceStep:''},{attribution:identity.attribution},
        {reportSource:{instance:'other',project:'p',module:null,file:'file'}}])
        assert.ok(decodeProfile({...profile,...change}).errors,JSON.stringify(change));
    const bad=harness(100,99);
    const result=await observeExecution(bad.store,bad.clock,true,id,bad.work(done));
    assert.equal(result.evidence.length,1);assert.equal(bad.trace.at(-1)[0],'status');
});
