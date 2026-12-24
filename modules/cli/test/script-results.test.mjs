import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {localObservationStore}=require('@laoban/session/local');
const {valueOrThrow:ok}=require('@laoban/errors');
const {prepareReports,collectReports}=require('../src/script-results');
const {nativeFileAccess}=require('@laoban/execution/local');
const {readLocalTextFile}=require('@laoban/filesystem/local');
const access={...nativeFileAccess,readText:readLocalTextFile};
const file='report.txt';
const definition={scope:'modules',file,clean:{file},extractor:'grep',extract:{
    status:{pattern:'^error',operation:'none'},errors:{pattern:'^error',operation:'lines'},
    'metrics.errors':{pattern:'^error',operation:'count'},
    'profile.durationMs':{pattern:'^Time: (.*)$',operation:'single',group:1,type:'number'}
}};
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
const preload=['--conditions=development','--require',require.resolve('ts-node/register/transpile-only')];
test('workspace collection honours make selection, cleans before execution, records failures, timings, provenance and skips stale reports',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-reports-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const config=join(root,'.laoban');await mkdir(config);
    const archive=m=>join(config,'results',m,file);
    for(const m of ['a','b','c']){
        await mkdir(join(root,m));await writeFile(join(root,m,'module.laoban.yaml'),JSON.stringify({name:m,language:'typescript',...(m==='b'?{links:['a']}:{})}));
    }
    // The producer is platform independent, and only writes reports for modules actually executed.
    await writeFile(join(root,'producer.cjs'),"const fs=require('node:fs');if(fs.existsSync('a/report.txt')||fs.existsSync('b/report.txt')||fs.existsSync('.laoban/results/a/report.txt')||fs.existsSync('.laoban/results/b/report.txt'))process.exit(77);fs.appendFileSync('producer-count','x');fs.writeFileSync('a/report.txt','Time: 12\\n');fs.writeFileSync('b/report.txt','error TS1234: bad\\nTime: 25\\n');process.exit(9)");
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'fixture',variables:{compileResults:file,errorPattern:'^error'},scripts:{compile:{description:'compile',script:{command:'global:node producer.cjs',result:[{scope:'workspace',source:'execution'},{...definition,file:'${compileResults}',clean:{file:'${compileResults}'},archive:'.laoban/results/${workspaceModuleOffset}/${compileResults}',extract:{...definition.extract,status:{pattern:'${errorPattern}',operation:'none'}}}]}}}}));
    const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});
    await writeFile(join(root,'.gitignore'),'report.txt\n.laoban/sessions/\n.laoban/status/\n.laoban/profile/\n.laoban/results/\nproducer-count\n.log\n');
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');git('add','.');git('commit','-qm','initial');
    await writeFile(join(root,'a','dirty'),'dirty');
    for(const m of ['a','b','c']){await writeFile(join(root,m,file),'stale');await mkdir(join(config,'results',m),{recursive:true});await writeFile(archive(m),'old archive');}
    const run=(...args)=>spawnSync(process.execPath,[...preload,cli,'compile','--directory',root,...args],{encoding:'utf8',env:{...process.env,TS_NODE_PROJECT:fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))}});
    const dry=run('--make','--dry-run','--json');assert.equal(dry.status,0,dry.stderr);
    const nodes=JSON.parse(dry.stdout).nodes;assert.equal(nodes.length,1);assert.deepEqual(nodes[0].action.validationMembers,['a','b']);
    assert.deepEqual(nodes[0].action.reports.map(r=>[r.module,r.definition.file,r.definition.archive]),['a','b'].map(m=>[m,file,'.laoban/results/'+m+'/'+file]));
    for(const m of ['a','b','c']){assert.equal(await readFile(join(root,m,file),'utf8'),'stale');assert.equal(await readFile(archive(m),'utf8'),'old archive');}
    const failed=run('--make');assert.notEqual(failed.status,0);assert.match(failed.stderr,/exit code 9/);
    assert.match(failed.stdout,/error TS1234: bad/);
    assert.equal(await readFile(join(root,'producer-count'),'utf8'),'x');
    assert.equal(await readFile(archive('a'),'utf8'),'Time: 12\n');assert.equal(await readFile(archive('b'),'utf8'),'error TS1234: bad\nTime: 25\n');
    assert.equal(await readFile(archive('c'),'utf8'),'old archive');
    for(const m of ['a','b'])await assert.rejects(stat(join(root,m,file)),{code:'ENOENT'});assert.equal(await readFile(join(root,'c',file),'utf8'),'stale');
    const store=localObservationStore(config),statuses=ok(await store.readStatus()),profiles=ok(await store.readProfile());
    assert.equal(statuses.length,3);assert.equal(profiles.length,3);
    const a=statuses.find(r=>r.attribution.module==='a'),b=statuses.find(r=>r.attribution.module==='b'),ws=statuses.find(r=>r.attribution.module===null);
    assert.equal(a.succeeded,true);assert.equal(b.succeeded,false);assert.equal(ws.exitCode,9);
    assert.deepEqual(b.metrics,{errors:1});assert.equal(b.reportSource.instance,ws.instance);assert.equal(b.logPath,ws.logPath);assert.ok((await stat(join(config,'sessions',ws.session,ws.logPath))).isFile());assert.equal(b.reportSource.archive,'.laoban/results/b/report.txt');
    assert.equal(profiles.find(r=>r.instance===b.instance).durationNs,25000000);
});
test('preflight is all-or-nothing; missing and malformed reports never fabricate success',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-report-preflight-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const identity={session:'2026-test',instance:'test',invocation:'compile',script:'compile',step:1,directory:'.'};
    await mkdir(join(root,'a'));await mkdir(join(root,'b'));await mkdir(join(root,'b',file));
    await writeFile(join(root,'a',file),'old');
    const reports=['a','b'].map(m=>({definition,directory:join(root,m),identity}));
    assert.ok('errors' in await prepareReports(access,reports));assert.equal(await readFile(join(root,'a',file),'utf8'),'old');
    const r=[reports[0]];ok(await prepareReports(access,r));await assert.rejects(stat(join(root,'a',file)),{code:'ENOENT'});
    const seen=[],store={appendStatus:async x=>seen.push(x),appendProfile:async x=>seen.push(x)},clock={currentTime:()=>new Date('2026-01-01T00:00:00Z')};
    const done={value:{kind:'exited',code:0}},failed={value:{kind:'exited',code:1}};
    assert.equal((await collectReports(access,store,clock,r,done,()=>{})).length,1);
    assert.equal((await collectReports(access,store,clock,r,failed,()=>{})).length,0);
    await writeFile(join(root,'a',file),'garbage');assert.equal((await collectReports(access,store,clock,r,done,()=>{})).length,1);
    assert.deepEqual(seen,[]);
});
test('archive stale results, missing producers, malformed reports and multiple extractors without losing raw bytes',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-archive-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const directory=join(root,'module'),archive='.laoban/results/module/report.txt',destination=join(root,archive);
    await mkdir(directory);await mkdir(join(root,'.laoban','results','module'),{recursive:true});
    const identity={session:'2026-test',instance:'test',invocation:'compile',script:'compile',step:1,directory:'module'};
    const r={definition:{...definition,archive},directory,archiveRoot:root,identity};
    const records=[],store={appendStatus:async x=>records.push(x),appendProfile:async x=>records.push(x)},clock={currentTime:()=>new Date('2026-01-01T00:00:00Z')};
    const done={value:{kind:'exited',code:0}},failed={value:{kind:'exited',code:1}};
    await writeFile(destination,'old');await writeFile(join(directory,file),'stale');
    ok(await prepareReports(access,[r]));
    await assert.rejects(stat(destination),{code:'ENOENT'});
    await assert.rejects(stat(join(directory,file)),{code:'ENOENT'});
    assert.deepEqual(await collectReports(access,store,clock,[r],failed,()=>{}),[]);
    await assert.rejects(stat(destination),{code:'ENOENT'});
    await writeFile(join(directory,file),'malformed');
    assert.equal((await collectReports(access,store,clock,[r],done,()=>{})).length,1);
    assert.equal(await readFile(destination,'utf8'),'malformed');assert.deepEqual(records,[]);
    await assert.rejects(stat(join(directory,file)),{code:'ENOENT'});
    // A failed pnpm producer can leave an empty/partial report for a cancelled module.
    // Archive it, report the missing fields, but do not add a second failure or invent success.
    for(const raw of ['', 'error TS1234: interrupted\n']){
        ok(await prepareReports(access,[r]));
        await writeFile(join(directory,file),raw);
        const output=[];
        assert.deepEqual(await collectReports(access,store,clock,[r],failed,chunk=>output.push(Buffer.from(chunk.content).toString())),[]);
        assert.match(output.join(''),/report incomplete or invalid \(no observation recorded\)/);
        assert.match(output.join(''),/profile.durationMs/);
        assert.equal(await readFile(destination,'utf8'),raw);
        assert.deepEqual(records,[]);
        await assert.rejects(stat(join(directory,file)),{code:'ENOENT'});
    }
    // Both extractors read the source before the single move.
    const other={...r,identity:{...identity,instance:'second'}};
    ok(await prepareReports(access,[r,other]));
    const bytes=Buffer.from('Time: 1\r\n');
    await writeFile(join(directory,file),bytes);
    assert.deepEqual(await collectReports(access,store,clock,[r,other],done,()=>{}),[]);
    assert.deepEqual(await readFile(destination),bytes);assert.equal(records.length,4);
    // Copy failure preserves original bytes.
    ok(await prepareReports(access,[r]));await writeFile(join(directory,file),bytes);
    const failing={...access,copy:async()=>{throw Error('no space');}};
    assert.match((await collectReports(failing,store,clock,[r],done,()=>{})).join(' '),/no space/);
    assert.deepEqual(await readFile(join(directory,file)),bytes);
});
test('preflight rejects a linked archive directory without touching any old report',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-archive-link-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const directory=join(root,'module'),outside=join(root,'outside');
    await mkdir(directory);await mkdir(outside);await mkdir(join(root,'.laoban'));
    await writeFile(join(directory,file),'keep');await writeFile(join(outside,file),'outside');
    await symlink(outside,join(root,'.laoban','results'),'junction');
    const r={definition:{...definition,archive:'.laoban/results/report.txt'},directory,archiveRoot:root,identity:{}};
    assert.ok('errors' in await prepareReports(access,[r]));
    assert.equal(await readFile(join(directory,file),'utf8'),'keep');
    assert.equal(await readFile(join(outside,file),'utf8'),'outside');
});
