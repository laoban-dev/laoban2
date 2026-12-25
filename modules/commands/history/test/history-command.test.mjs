import {runHistory} from '../test-support/history-fixture.mjs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,appendFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const require=createRequire(import.meta.url);
const {formatHistoryDuration,historyTable,renderProfile}=require('../src/history-command');
const {profileHistory}=require('@laoban/session');
const {legacyInstanceLogPath,instanceLogPath}=require('@laoban/node-session');
const {localObservationStore:createObservationStore}=require('@laoban/node-session');
const observationFiles=require('@laoban/filesystem-local');
const localObservationStore=root=>createObservationStore(root,{paths:observationFiles.nativePathOperations,inspect:observationFiles.inspectLocalPath,list:observationFiles.readLocalDirectoryEntries,readBytes:observationFiles.readLocalBinaryFile});

const s1='20261222-120000-first',s2='20261222-120001-second';
const ownerA={project:'workspace',module:'ownerA',component:'library'};
const ownerZ={project:'workspace',module:'ownerZ',component:'client'};
function event(session,instance,invocation,script,directory,step,seconds,succeeded,warnings,durationNs,attribution){
    const common={schemaVersion:1,session,instance,invocation,script,directory,step,finishedAt:'2026-12-22T12:00:0'+seconds+'Z',
        ...(attribution?{attribution}:{})};
    return [{...common,succeeded,exitCode:succeeded?0:7,errors:succeeded?[]:['compile error'],warnings},{...common,durationNs}];
}
const aCompile=event(s2,'a-compile','check','compile','a',1,2,true,[],1000000000,ownerA);
const aTest1=event(s1,'at1','check','test','a',1,1,true,['warning'],100000000,ownerA);
const aTest2=event(s2,'at1','check','test','a',1,3,true,[],200000000,ownerA);
const aTest3=event(s2,'at2','check','test','a',2,4,false,[],300000000,ownerA);
const zPublish=event(s1,'zp','publish','publish','z',1,2,true,[],2000000000,ownerZ);
const zCompile1=event(s1,'zc','check','compile','z',1,1,false,[],10000000,ownerZ);
const zCompile2=event(s2,'zc','check','compile','z',1,5,true,[],600000000,ownerZ);
const legacy=event(s1,'legacy','check','test','legacy',1,2,true,[],20000000);
const fixture=[aTest3,zCompile2,aCompile,aTest1,zPublish,zCompile1,aTest2];
const jsonl=rows=>rows.map(r=>JSON.stringify(r)+'\n').join('');
async function setup(t){
    const root=await realpath(await mkdtemp(join(tmpdir(),'laoban-cli-history-')));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const config=join(root,'.laoban'),nested=join(root,'nested');
    await mkdir(config);await mkdir(nested);
    await writeFile(join(config,'laoban.yaml'),'broken YAML: [');
    const run=(...args)=>runHistory(nested,[...args,'--directory',nested]);
    const success=async(...args)=>{const r=await run(...args);assert.equal(r.code,0,r.stderr);return r.stdout;};
    const json=async(...args)=>JSON.parse(await success(...args,'--json'));
    const statusFile=join(config,'status','mixed.jsonl'),profileFile=join(config,'profile','mixed.jsonl');
    const populate=async()=>{
        await mkdir(join(config,'status'));await mkdir(join(config,'profile'));
        await writeFile(statusFile,jsonl(fixture.map(x=>x[0])));
        await writeFile(join(config,'status','legacy.jsonl'),jsonl([legacy[0]]));
        await writeFile(profileFile,jsonl([...fixture,legacy].map(x=>x[1])));
    };
    return {root,config,nested,run,success,json,populate,statusFile,profileFile};
}

// Port of Haskell CliSpec.testHistoryCommands: same fixtures, CLI parser,
// historical ownership, presentation, filtering, and read-only contracts.
test('missing history has headers only, even with malformed or absent current YAML',async t=>{
    const {config,success,json}=await setup(t);
    assert.equal(await success('status'),'DIRECTORY\n');
    assert.equal(await success('profile'),'DIRECTORY  SCRIPT  STEP  LAST  MEAN  MIN  MAX  N\n');
    assert.deepEqual(await readdir(config),['laoban.yaml']);
    await rm(join(config,'laoban.yaml'));
    assert.deepEqual((await json('status')).rows,[]);
    assert.deepEqual(await readdir(config),[]);
});
test('status matrix is alphabetical, rectangular, latest, and retains missing cells',async t=>{
    const {root,populate,success,json}=await setup(t);await populate();
    assert.equal(await success('status'),'DIRECTORY  compile  publish  test\na          true              false\nlegacy                       true\nz          true     true\n');
    const latest=await json('status');
    assert.equal(latest.root,root.replaceAll('\\','/'));
    assert.deepEqual(latest.columns,['compile','publish','test']);
    assert.deepEqual(latest.rows.map(r=>r.directory),['a','legacy','z']);
    const [compile,missing,tests]=latest.rows[0].cells;
    assert.equal(compile.status,true);assert.equal(missing,null);
    assert.deepEqual(tests,{session:s2,finishedAt:aTest3[0].finishedAt,status:false,attempts:2});
    const failed=await json('status','--failed');
    assert.deepEqual(failed.columns,latest.columns);
    assert.deepEqual(failed.rows.map(r=>r.directory),['a']);
    assert.deepEqual(failed.rows[0].cells,[null,null,tests]);
});
test('history filters use authored historical ownership, actual folders, exact script and invocation',async t=>{
    const {populate,run,json}=await setup(t);await populate();
    const filtered=await run('status','-m','^ownerA$','-c','^library$','--project','^workspace$','--json');
    assert.equal(filtered.code,0,filtered.stderr);
    assert.deepEqual(JSON.parse(filtered.stdout).rows.map(r=>r.directory),['a']);
    assert.match(filtered.stderr,/1 historical observation\(s\) have no recorded ownership/);
    assert.deepEqual((await json('status','--module','^a$')).rows,[]);
    assert.deepEqual((await json('status','--folder','^a$')).rows.map(r=>r.directory),['a']);
    assert.deepEqual((await json('status','--invocation','publish','--script','publish')).rows.map(r=>r.directory),['z']);
    assert.deepEqual((await json('status','--script','tes')).rows,[]);
    const noUnknown=await run('status','--module','ownerA','--folder','^a$');
    assert.equal(noUnknown.stderr,'');
});
test('full status retains exact latest attempts, errors, warnings and attributed log locations',async t=>{
    const {populate,success,json}=await setup(t);await populate();
    const latest=await json('status','--module','^ownerA$','--script','test','--full');
    assert.deepEqual(latest.records,[aTest2[0],aTest3[0]]);
    const details=await json('status','--session',s2,'--script','test','--full');
    assert.deepEqual(details.records.map(r=>r.step),[1,2]);
    const full=await success('status','--failed','--full');
    assert.match(full,/compile error/);
    assert.ok(full.includes('.laoban/sessions/'+s2+'/'+legacyInstanceLogPath('at2','ownerA','workspace')));
    assert.match(await success('status','--session',s1,'--script','test','--full'),/warning/);
    assert.doesNotMatch(await success('status','--folder','legacy','--full'),/\.laoban\/sessions\//);
});
test('profile summarises individual durations per recorded step, sorts, filters success before applying limit, and exposes raw attempts',async t=>{
    const {populate,success,json}=await setup(t);await populate();
    const {rows}=await json('profile','--last','2','--sort','mean');
    assert.deepEqual(rows.map(r=>r.script),['publish','compile','compile','test','test','test']);
    assert.deepEqual(rows.find(r=>r.directory==='a'&&r.script==='test'&&r.step===1),{
        directory:'a',script:'test',step:1,lastNs:200000000,meanNs:150000000,minNs:100000000,maxNs:200000000,samples:2});
    assert.deepEqual(rows.find(r=>r.directory==='a'&&r.script==='test'&&r.step===2),{
        directory:'a',script:'test',step:2,lastNs:300000000,meanNs:300000000,minNs:300000000,maxNs:300000000,samples:1});
    const clean=await json('profile','--successful','--last','1','--script','test');
    assert.equal(clean.rows.find(r=>r.directory==='a').lastNs,100000000);
    assert.deepEqual((await json('profile','--session',s2,'--script','test','--full')).records,[aTest2[1],aTest3[1]]);
    assert.match(await success('profile','--sort','last','--script','publish'),/2\.00s/);
    for(const order of ['last','min','max']){
        const sorted=(await json('profile','--sort',order)).rows.map(r=>r[order+'Ns']);
        assert.deepEqual(sorted,[...sorted].sort((a,b)=>b-a));
    }
    assert.equal((await json('profile','--sort','mean','--full')).records[0].script,'publish');
});
test('history reads allocate and mutate nothing; malformed streams fail independently',async t=>{
    const {config,populate,success,run,statusFile,profileFile}=await setup(t);await populate();
    const before=await readdir(config),status=await readFile(statusFile),profile=await readFile(profileFile);
    await success('status');await success('profile','--successful');
    assert.deepEqual(await readdir(config),before);
    assert.deepEqual(await readFile(statusFile),status);assert.deepEqual(await readFile(profileFile),profile);
    await appendFile(statusFile,'{bad json}\n');
    for(const args of [['status'],['profile','--successful']]){
        const r=await run(...args);assert.equal(r.code,1);assert.equal(r.stdout,'');assert.match(r.stderr,/mixed\.jsonl/);
    }
    await success('profile');
});
test('invalid options are rejected before reporting history',async t=>{
    const {run}=await setup(t);
    for(const args of [['status','--last','2'],['status','--successful'],['profile','--failed'],
        ...['0','-1','1.5','1e2','9007199254740992','no'].map(n=>['profile','--last',n]),
        ['profile','--sort','unknown'],['status','--session','../escape'],['status','--module','[']]){
        const r=await run(...args);assert.notEqual(r.code,0,args.join(' '));assert.equal(r.stdout,'');assert.ok(r.stderr);
    }
});
test('default profile limit is ten sessions per series; real module observations accessible through history command',async t=>{
    const {config,nested,root,json}=await setup(t);
    const store=localObservationStore(config);
    for(let i=0;i<12;i++){
        const [status,profile]=event('20261224-session-'+String(i).padStart(2,'0'),'instance','check','test','a',1,1,true,[],i,ownerA);
        await store.appendStatus(status);await store.appendProfile(profile);
    }
    const {rows}=await json('profile');assert.equal(rows[0].samples,10);assert.equal(rows[0].minNs,2);assert.equal(rows[0].lastNs,11);
    const result=await json('status');assert.equal(result.root,root.replaceAll('\\','/'));
    assert.equal(result.rows[0].cells[0].session,'20261224-session-11');
});
test('presentation preserves individual large measured durations and sanitises terminal controls',()=>{
    const one={...aTest2[1],durationNs:Number.MAX_SAFE_INTEGER};
    const two={...aTest3[1],durationNs:Number.MAX_SAFE_INTEGER};
    const rows=JSON.parse(renderProfile('/root',{json:true},'directory',profileHistory([one,two]))).rows;
    assert.deepEqual(rows.map(r=>[r.step,r.lastNs,r.samples]),[[1,Number.MAX_SAFE_INTEGER,1],[2,Number.MAX_SAFE_INTEGER,1]]);
    assert.equal(formatHistoryDuration(1000000000n),'1.00s');
    assert.equal(formatHistoryDuration({numerator:10050000n,denominator:2n}),'0.01s');
    assert.equal(historyTable([['X'],['a\nb\x1b']]),'X\na b\n');
});

test('status detail uses the recorded readable log path rather than recomputing old names',async t=>{
    const {populate,success,json,config}=await setup(t);await populate();
    const store=localObservationStore(config);
    const logPath=instanceLogPath('opaque','@laoban/graph','workspace',{script:'compile',step:1,group:2});
    const [status]=event('20261224-session-new','new','compile','compile','modules/graph',1,6,true,[],100,ownerA);
    await store.appendStatus({...status,logPath});
    const detail=await success('status','--full','--session',status.session);
    assert.ok(detail.includes('.laoban/sessions/'+status.session+'/'+logPath));
    assert.equal((await json('status','--session',status.session,'--full')).records[0].logPath,logPath);
});

test('history displays seconds consistently, rounding only at the presentation boundary',()=>{
    for(const [ns,expected] of [[0n,'0.00s'],[4999999n,'0.00s'],[5000000n,'0.01s'],[445360000n,'0.45s'],
        [994999999n,'0.99s'],[995000000n,'1.00s'],[1000000000n,'1.00s'],[107400000000n,'107.40s'],
        [90071992547409930000000n,'90071992547409.93s']])
        assert.equal(formatHistoryDuration(ns),expected);
    assert.equal(formatHistoryDuration({numerator:9999999n,denominator:2n}),'0.00s');
    assert.equal(formatHistoryDuration({numerator:10000000n,denominator:2n}),'0.01s');
});

test('workspace profile does not sum repeated attempts or distinct steps in a session',async t=>{
    const {config,json,success}=await setup(t),store=localObservationStore(config);
    const owner={project:'demo',module:null,component:null};
    const events=[
        event(s1,'slow','check','test','.',2,1,true,[],50e9,owner),
        event(s1,'other','check','test','.',2,2,true,[],18e9,owner),
        event(s1,'different-step','check','test','.',3,3,true,[],12e9,owner)
    ];
    for(const [status,profile] of events){await store.appendStatus(status);await store.appendProfile(profile);}
    const {rows}=await json('profile','--session',s1);
    assert.deepEqual(rows.map(r=>[r.directory,r.step,r.lastNs,r.meanNs,r.minNs,r.maxNs,r.samples]),[
        ['.',2,18e9,34e9,18e9,50e9,2],['.',3,12e9,12e9,12e9,12e9,1]
    ]);
    assert.equal((await json('profile','--full','--session',s1)).records.length,3);
    const text=await success('profile','--session',s1);
    assert.match(text,/STEP/);assert.doesNotMatch(text,/68\.00s/);
});

test('current session root comparison follows the file port case rules, independently of the host',async t=>{
    const {root,nested}=await setup(t);
    const services={
        currentSession:()=>s2,inheritedSession:()=>({root:root.toUpperCase()}),
        configFiles:{...observationFiles.localFileAccess,pathIdentity:p=>p.toLowerCase()}
    };
    const args=['status','--session','current'];
    const yes=await runHistory(nested,args,services);
    assert.equal(yes.code,0,yes.stderr);
    const no=await runHistory(nested,args,{...services,configFiles:{...services.configFiles,pathIdentity:p=>p}});
    assert.equal(no.code,1);assert.match(no.stderr,/belongs to another workspace/);
});
