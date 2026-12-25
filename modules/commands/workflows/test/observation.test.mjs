import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {localObservationStore:createObservationStore}=require('@laoban/node-session');
const observationFiles=require('@laoban/filesystem-local');
const localObservationStore=root=>createObservationStore(root,{paths:observationFiles.nativePathOperations,inspect:observationFiles.inspectLocalPath,list:observationFiles.readLocalDirectoryEntries,readBytes:observationFiles.readLocalBinaryFile});
const {valueOrThrow:ok}=require('@laoban/errors');
async function fixture(t){
    const parent=await mkdtemp(join(tmpdir(),'laoban-observation-cli-'));t.after(()=>rm(parent,{recursive:true,force:true}));
    const root=join(parent,'workspace'),external=join(parent,'external');await mkdir(root);await mkdir(external);
    const config=join(root,'.laoban'),alpha=join(root,'modules','alpha');
    await mkdir(config);await mkdir(join(alpha,'sub'),{recursive:true});
    await writeFile(join(alpha,'module.laoban.yaml'),JSON.stringify({name:'alpha',component:'example',language:'typescript'}));
    const scripts={
        measured:{status:true,script:['shell:exit 0',{command:'file:pwd',status:false},{command:'file:pwd',guard:false},'file:pwd']},
        nested:{script:['script:measured','script:measured',{command:'global:echo workspace',status:true}]},
        unmeasured:{script:'file:pwd'},
        broken:{status:true,script:['shell:exit 9','file:mkDir(never)']},
        elsewhere:{script:{command:'file:pwd',directory:'sub',status:true}},
        external:{script:{command:'file:pwd',directory:external,status:true}},
        evidence:{status:true,script:['file:pwd','file:mkDir(continued)']}
    };
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'sessions-test',scripts:Object.fromEntries(Object.entries(scripts).map(([name,script])=>[name,{description:name,...script}]))}));
    await writeFile(join(config,'config.yaml'),JSON.stringify({session:{metadata:false,plan:false,events:false,result:true}}));
    const run=(...args)=>runCli(root,args);
    const success=async(...args)=>{const r=await run(...args);assert.equal(r.status,0,r.stderr);return r;};
    return {root,config,alpha,external,store:localObservationStore(config),run,success};
}
const common=({session,instance,invocation,script,step,directory,attribution,schemaVersion,finishedAt})=>({session,instance,invocation,script,step,directory,attribution,schemaVersion,finishedAt});
test('Haskell CLI observations: opt-in, repeated references, actual working directory, workspace attribution, failures, dry-run',async t=>{
    const {config,alpha,external,store,run,success}=await fixture(t);
    await success('nested','--dry-run');await success('nested','--plan','normalised','--json');
    await assert.rejects(stat(join(config,'sessions')),{code:'ENOENT'});
    await success('unmeasured');
    for(const kind of ['status','profile'])await assert.rejects(stat(join(config,kind)),{code:'ENOENT'});
    const r=await success('nested');assert.equal(r.stderr,'');
    const statuses=ok(await store.readStatus()),profiles=ok(await store.readProfile());
    assert.equal(statuses.length,5);assert.equal(profiles.length,5);
    const byId=rs=>rs.map(common).sort((a,b)=>a.instance.localeCompare(b.instance));
    assert.deepEqual(byId(statuses),byId(profiles));assert.equal(new Set(statuses.map(s=>s.instance)).size,5);
    assert.ok(statuses.every(s=>s.invocation==='nested'&&s.succeeded&&s.schemaVersion===1&&s.errors.length===0&&s.warnings.length===0));
    const moduleRecords=statuses.filter(s=>s.script==='measured');
    assert.equal(moduleRecords.length,4);assert.deepEqual(moduleRecords.map(s=>s.step).sort(),[1,1,4,4]);
    for(const s of moduleRecords){assert.equal(s.directory,'modules/alpha');assert.deepEqual(s.attribution,{project:'sessions-test',module:'alpha',component:'example'});assert.equal(s.exitCode,s.step===1?0:null);}
    const ws=statuses.find(s=>s.script==='nested');assert.match(ws.session,/^\d{4}-\d{2}-\d{2}-\d{3,}-nested$/);assert.equal(ws.directory,'.');assert.match(ws.logPath,/^logs\/project-sessions-test\/nested-step-\d+-group-\d+[.]log$/);
    for(const s of statuses){assert.ok((await stat(join(config,'sessions',s.session,s.logPath))).isFile());assert.ok(!s.logPath.includes('%'));}assert.deepEqual(ws.attribution,{project:'sessions-test',module:null,component:null});
    assert.ok(profiles.every(p=>Number.isSafeInteger(p.durationNs)&&p.durationNs>=0));
    assert.ok(statuses.every(s=>s.session===statuses[0].session));
    assert.equal((await stat(join(config,'sessions',ws.session,'result.json'))).isFile(),true);
    await assert.rejects(stat(join(config,'sessions',ws.session,'events.jsonl')),{code:'ENOENT'});
    await success('elsewhere');
    const elsewhere=ok(await store.readStatus()).find(s=>s.script==='elsewhere');
    assert.equal(elsewhere.directory,'modules/alpha/sub');assert.equal(elsewhere.attribution.module,'alpha');
    await success('external');
    const outside=ok(await store.readStatus()).find(s=>s.script==='external');
    assert.equal(outside.directory,external.replaceAll('\\','/'));assert.equal(outside.attribution.module,'alpha');
    const moduleHistory=join(config,'status','by-module','modules','alpha.jsonl');
    const allModuleRecords=(await readFile(moduleHistory,'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(allModuleRecords.some(r=>r.directory==='modules/alpha/sub'));assert.ok(allModuleRecords.some(r=>r.directory===outside.directory));
    const failed=await run('broken');assert.notEqual(failed.status,0);assert.match(failed.stderr,/exit code 9/);
    const failures=ok(await store.readStatus()).filter(s=>s.script==='broken');
    assert.equal(failures.length,1);assert.equal(failures[0].exitCode,9);assert.equal(failures[0].succeeded,false);
    assert.deepEqual(failures[0].errors,['Process exited with code 9']);
    assert.equal(ok(await store.readProfile()).filter(s=>s.script==='broken').length,1);
    await assert.rejects(stat(join(alpha,'never')),{code:'ENOENT'});
    // The new default keeps these recent observations and their sessions.
    const beforeClean=ok(await store.readStatus());
    await success('clean');
    assert.deepEqual(ok(await store.readStatus()),beforeClean);
    await success('clean','--full');
    for(const kind of ['status','profile','sessions'])await assert.rejects(stat(join(config,kind)),{code:'ENOENT'});
});
test('history write failure fails evidence, not command readiness; other history still written',async t=>{
    const {config,alpha,store,run}=await fixture(t);
    await writeFile(join(config,'status'),'obstruction');
    const r=await run('evidence');assert.notEqual(r.status,0);assert.match(r.stderr,/Append status history/);
    assert.equal((await stat(join(alpha,'continued'))).isDirectory(),true);
    assert.equal(ok(await store.readProfile()).length,2);
    const sessions=await readdir(join(config,'sessions'));assert.equal(sessions.length,1);
    const result=JSON.parse(await readFile(join(config,'sessions',sessions[0],'result.json'),'utf8'));
    assert.equal(result.commandsSucceeded,true);assert.equal(result.evidenceSucceeded,false);assert.equal(result.succeeded,false);
});
