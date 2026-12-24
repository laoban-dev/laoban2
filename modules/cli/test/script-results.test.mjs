import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat} from 'node:fs/promises';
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
    for(const m of ['a','b','c']){
        await mkdir(join(root,m));await writeFile(join(root,m,'module.laoban.yaml'),JSON.stringify({name:m,language:'typescript',...(m==='b'?{links:['a']}:{})}));
    }
    // The producer is platform independent, and only writes reports for modules actually executed.
    await writeFile(join(root,'producer.cjs'),"const fs=require('node:fs');if(fs.existsSync('a/report.txt')||fs.existsSync('b/report.txt'))process.exit(77);fs.writeFileSync('a/report.txt','Time: 12\\n');fs.writeFileSync('b/report.txt','error TS1234: bad\\nTime: 25\\n');process.exit(9)");
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'fixture',scripts:{compile:{description:'compile',script:{command:'global:node producer.cjs',result:[{scope:'workspace',source:'execution'},definition]}}}}));
    const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});
    await writeFile(join(root,'.gitignore'),'report.txt\n.laoban/sessions/\n.laoban/status/\n.laoban/profile/\n.log\n');
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');git('add','.');git('commit','-qm','initial');
    await writeFile(join(root,'a','dirty'),'dirty');
    for(const m of ['a','b','c'])await writeFile(join(root,m,file),'stale');
    const run=(...args)=>spawnSync(process.execPath,[...preload,cli,'compile','--directory',root,...args],{encoding:'utf8',env:{...process.env,TS_NODE_PROJECT:fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))}});
    const dry=run('--make','--dry-run','--json');assert.equal(dry.status,0,dry.stderr);
    assert.deepEqual(JSON.parse(dry.stdout).nodes[0].action.validationMembers,['a','b']);
    for(const m of ['a','b','c'])assert.equal(await readFile(join(root,m,file),'utf8'),'stale');
    const failed=run('--make');assert.notEqual(failed.status,0);assert.match(failed.stderr,/exit code 9/);
    assert.match(failed.stdout,/error TS1234: bad/);assert.equal(await readFile(join(root,'c',file),'utf8'),'stale');
    const store=localObservationStore(config),statuses=ok(await store.readStatus()),profiles=ok(await store.readProfile());
    assert.equal(statuses.length,3);assert.equal(profiles.length,3);
    const a=statuses.find(r=>r.attribution.module==='a'),b=statuses.find(r=>r.attribution.module==='b'),ws=statuses.find(r=>r.attribution.module===null);
    assert.equal(a.succeeded,true);assert.equal(b.succeeded,false);assert.equal(ws.exitCode,9);
    assert.deepEqual(b.metrics,{errors:1});assert.equal(b.reportSource.instance,ws.instance);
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
