import {runLog} from '../test-support/history-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,writeFile,rm,symlink,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
const require=createRequire(import.meta.url);
const {failureLogHints,resolveLogSession}=require('../src/log-command');
const {instanceLogPath,legacyInstanceLogPath}=require('@laoban/session');
const {localObservationStore:createObservationStore}=require('@laoban/session/local');
const observationFiles=require('@laoban/filesystem-local');
const localObservationStore=root=>createObservationStore(root,{inspect:observationFiles.inspectLocalPath,list:observationFiles.readLocalDirectoryEntries,readBytes:observationFiles.readLocalBinaryFile});
const ids=['2026-12-25-001-test','2026-12-25-002-test','2026-12-26-001-check'];
const module='@laoban/session',project='@laoban/root';
const direct=instanceLogPath('i',module,project,{script:'test',step:1,group:1});
const legacy=legacyInstanceLogPath('old',module,project);
const shared=instanceLogPath('global',null,project,{script:'test',step:2,group:1});
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-log-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const state=join(root,'.laoban'),sessions=join(state,'sessions');
    await mkdir(sessions,{recursive:true});
    const put=async(id,path,txt)=>{const file=join(sessions,id,...path.split('/'));await mkdir(dirname(file),{recursive:true});await writeFile(file,txt);};
    await writeFile(join(state,'laoban.yaml'),': [ invalid');
    return {root,state,sessions,put,run:(...args)=>runLog(root,args)};
}
test('latest session or latest literal substring, exact ID wins; no YAML or writes required',async t=>{
    const {run,put,sessions}=await fixture(t);
    for(const [i,id] of ids.entries())await put(id,direct,'output '+i+' 日本語\n');
    for(const [args,i] of [[[],2],[['--session','test'],1],[['002'],1],[['--session',ids[0]],0],[['--session','12-25'],1]]){
        const r=await run(...args);assert.equal(r.code,0,r.stderr);
        assert.match(r.stdout,new RegExp('Session: '+ids[i]));
        assert.match(r.stdout,new RegExp('output '+i+' 日本語'));
        assert.equal((r.stdout.match(/output /g)??[]).length,1);
    }
    // Actual start dates override directory naming/mtime when available.
    await put(ids[0],'session.json',JSON.stringify({schema:1,session:ids[0],started:'2026-12-25T23:00:00Z',invocation:{}}));
    await put(ids[1],'session.json',JSON.stringify({schema:1,session:ids[1],started:'2026-12-25T01:00:00Z',invocation:{}}));
    assert.match((await run('test')).stdout,/001-test/);
    assert.match((await run(ids[1])).stdout,/002-test/);
    for(const args of [['no-match'],['../outside'],['--session',''],['test','--session','001'],['-p','not-a-package']]){
        const r=await run(...args);assert.notEqual(r.code,0);assert.equal(r.stdout,'');
    }
    assert.equal((await readdir(sessions)).length,3);
    const rows=[{session:'2026-test',started:null,completed:null},{session:'2026-test-longer',started:null,completed:null}];
    assert.equal(resolveLogSession(rows,'2026-test').value,'2026-test');
});
test('package selection finds readable and legacy direct logs plus shared producer, deduplicates, excludes other owners and sessions',async t=>{
    const {run,put,state}=await fixture(t),id=ids[1];
    await put(id,direct,'DIRECT\n');await put(id,legacy,'LEGACY\n');await put(id,shared,'SHARED\n');
    await put(id,instanceLogPath('other','@laoban/other',project),'OTHER\n');
    await put(id,instanceLogPath('unrelated',null,project),'UNRELATED\n');
    await put(ids[0],direct,'OLD\n');
    const store=localObservationStore(state);
    for(const [i,owner] of [module,module,'@laoban/other'].entries())await store.appendStatus({
        schemaVersion:1,session:id,instance:'report'+i,invocation:'test',script:'test',step:2,directory:'modules/session',
        finishedAt:'2026-12-25T01:00:00Z',succeeded:false,exitCode:null,errors:[],warnings:[],logPath:shared,
        attribution:{project,module:owner,component:null}
    },'modules/session');
    const r=await run('-p',module,'--session','002');assert.equal(r.code,0,r.stderr);
    for(const s of ['DIRECT','LEGACY','SHARED'])assert.equal(r.stdout.split(s).length,2);
    assert.doesNotMatch(r.stdout,/OTHER|OLD|UNRELATED/);
    const copied=[];
    const clipped=await runLog(state,['-p',module,'--session','002','--clip'],{copyToClipboard:async text=>{copied.push(text);}});
    assert.equal(clipped.code,0,clipped.stderr);
    assert.deepEqual(copied,[r.stdout]);
    assert.equal(clipped.stdout,r.stdout);
    const all=await run();assert.equal(all.code,0,all.stderr);assert.match(all.stdout,/OTHER/);assert.match(all.stdout,/UNRELATED/);
    const missing=await run('-p','@laoban/missing');assert.notEqual(missing.code,0);assert.match(missing.stderr,/No recorded logs/);
    const corrupt=await runLog(state,['-p',module],{observationSource:()=>({readStatus:async()=>({errors:['broken history']})})});
    assert.equal(corrupt.code,0,corrupt.stderr);assert.match(corrupt.stderr,/broken history/);assert.match(corrupt.stdout,/DIRECT/);
});
test('linked log files and owner directories are never replayed',async t=>{
    const {root,run,put,sessions,state}=await fixture(t),id=ids[0],outside=join(root,'outside');
    await mkdir(outside);await writeFile(join(outside,'secret.log'),'SECRET');
    await put(id,direct,'DIRECT');
    const owner=join(sessions,id,'logs','module-'+ 'unsafe');
    try{await symlink(outside,owner,'junction');}catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code)){t.skip('symlinks unavailable');return;}throw e;}
    const all=await run();assert.equal(all.code,0,all.stderr);assert.doesNotMatch(all.stdout,/SECRET/);
    const store=localObservationStore(state);
    await store.appendStatus({schemaVersion:1,session:id,instance:'unsafe',invocation:'test',script:'test',step:2,directory:'.',
        finishedAt:'2026-12-25T01:00:00Z',succeeded:false,exitCode:null,errors:[],warnings:[],logPath:'logs/module-unsafe/secret.log',
        attribution:{project,module,component:null}},'modules/session');
    const r=await run('-p',module);assert.notEqual(r.code,0);assert.doesNotMatch(r.stdout,/SECRET/);
});
test('empty session history and no logs never silently fall back to another session',async t=>{
    const {run,put,sessions}=await fixture(t);
    assert.match((await run()).stderr,/No recorded sessions/);
    await put(ids[0],direct,'OLD');await mkdir(join(sessions,ids[1]));
    const r=await run();assert.notEqual(r.code,0);assert.match(r.stderr,/No recorded logs.*002-test/);assert.doesNotMatch(r.stdout,/OLD/);
});
test('failure hints pin the session, deduplicate, sort, and exclude unsafe shell arguments',()=>{
    assert.equal(failureLogHints(ids[1],['@laoban/z','@laoban/a','@laoban/z','bad; command']),[
        'Your task failed. To see the logs run:',
        '   laoban log -p @laoban/a --session '+ids[1],
        '   laoban log -p @laoban/z --session '+ids[1],
        '   laoban log --session '+ids[1]
    ].join('\n'));
    assert.match(failureLogHints(ids[1],[],true),/^Recording failed.*\n   laoban log --session /);
});

test('clipboard receives the complete Unicode replay once, and normal log never calls the port',async t=>{
    const {root,run,put}=await fixture(t);
    await put(ids[0],direct,'ignored older log');
    await put(ids[1],direct,'日本語 🧪\r\nsecond line');
    await put(ids[1],legacy,'more logs\n');
    const copied=[];
    const overrides={copyToClipboard:async text=>{await Promise.resolve();copied.push(text);}};
    const normal=await runLog(root,['test'],overrides);assert.equal(normal.code,0,normal.stderr);
    assert.deepEqual(copied,[]);
    const result=await runLog(root,['test','--clip'],overrides);
    assert.equal(result.code,0,result.stderr);assert.deepEqual(copied,[normal.stdout]);
    assert.equal(result.stdout,normal.stdout);
});
test('clipboard is not touched on selection or read errors; copy failures never claim success',async t=>{
    const {root,put}=await fixture(t);
    await put(ids[0],direct,'first');await put(ids[0],legacy,'second');
    const copied=[],copyToClipboard=async text=>{copied.push(text);};
    for(const args of [['--session','does-not-exist'],['-p','missing'],['../escape']]){
        const r=await runLog(root,[...args,'--clip'],{copyToClipboard});
        assert.notEqual(r.code,0);assert.equal(r.stdout,'');
    }
    const {localFileAccess}=require('@laoban/filesystem-local');
    const configFiles={...localFileAccess,readBytes:async path=>{
            if(path.endsWith(legacy.split('/').at(-1)))throw Error('cannot read second log');
            return localFileAccess.readBytes(path);
    }};
    const plainReadFailure=await runLog(root,[],{configFiles});
    const r=await runLog(root,['--clip'],{copyToClipboard,configFiles});
    assert.notEqual(r.code,0);assert.match(r.stderr,/cannot read second log/);assert.equal(r.stdout,plainReadFailure.stdout);
    assert.match(r.stdout,/Session: /);
    assert.deepEqual(copied,[]);
    const plain=await runLog(root,[]);assert.equal(plain.code,0,plain.stderr);
    const failed=await runLog(root,['--clip'],{copyToClipboard:async()=>{throw Error('clipboard busy');}});
    assert.notEqual(failed.code,0);assert.match(failed.stderr,/Copy logs to clipboard.*clipboard busy/);assert.equal(failed.stdout,plain.stdout);
    const unavailable=await runLog(root,['--clip']);assert.notEqual(unavailable.code,0);assert.match(unavailable.stderr,/Clipboard output is unavailable/);assert.equal(unavailable.stdout,plain.stdout);
});
