import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {runHistory} from '../test-support/history-fixture.mjs';
const require=createRequire(import.meta.url);
const testFormats=require('@laoban/config-discovery').standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
const {localFileAccess,readLocalDirectoryEntries,readLocalTextFile}=require('@laoban/filesystem-local');
const {walkProjectFilesWith}=require('@laoban/directory-walker-local').createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);
const {discoverLocalProject}=require('@laoban/module-discovery/local').createLocalModuleServices(localFileAccess,walkProjectFilesWith,testFormats);
const {localObservationStore:createObservationStore}=require('@laoban/node-session');
const observationFiles=require('@laoban/filesystem-local');
const localObservationStore=root=>createObservationStore(root,{paths:observationFiles.nativePathOperations,inspect:observationFiles.inspectLocalPath,list:observationFiles.readLocalDirectoryEntries,readBytes:observationFiles.readLocalBinaryFile});

async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-critical-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'demo'}));
    const moduleFile=async(name,links=[],dir=name)=>{
        const directory=join(root,'modules',dir);await mkdir(directory,{recursive:true});
        await writeFile(join(directory,'module.laoban.yaml'),JSON.stringify({name,links}));
    };
    for(const [name,links] of [['a',[]],['b',['a']],['c',['a']],['d',['b','c']],['e',[]]])await moduleFile(name,links);
    const store=localObservationStore(join(root,'.laoban'));
    const session='2026-12-25-001-compile';
    const sample=(id='one',s=session,finishedAt='2026-12-25T10:00:00Z')=>({schemaVersion:1,session:s,instance:id,invocation:'check',script:'compile',step:1,directory:'.',finishedAt,attribution:{project:'demo',module:null,component:null}});
    const add=async(common,duration,succeeded=true)=>{
        await store.appendProfile({...common,durationNs:duration*1e9});
        await store.appendStatus({...common,succeeded,exitCode:0,errors:[],warnings:[]});
    };
    const report=async(parent,name,duration,overrides={},succeeded=true)=>add({...parent,instance:parent.instance+':'+name,directory:'modules/'+name,attribution:{...parent.attribution,module:name},reportSource:{instance:parent.instance,project:'demo',module:null,file:'tsc-results.txt'},...overrides},duration,succeeded);
    const complete=async(parent=sample())=>{
        await add(parent,10);
        for(const [n,d] of [['a',2],['b',3],['c',1],['d',2],['e',5]])await report(parent,n,d);
    };
    const run=(...args)=>runHistory(root,['profile','--critical-path',...args],{loadProject:discoverLocalProject});
    const json=async(...args)=>{const r=await run('--json',...args);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
    return {root,run,json,complete,sample,add,report,moduleFile,session};
}
test('critical path uses one workspace execution, totals and prerequisite-first path; CLI renders seconds',async t=>{
    const f=await fixture(t);await f.complete();
    const j=await f.json();
    assert.equal(j.workspaceDurationNs,10e9);assert.equal(j.knownCriticalPathNs,7e9);assert.equal(j.knownModuleTimeNs,13e9);
    assert.equal(j.complete,true);assert.equal(j.measuredModules,5);assert.deepEqual(j.path.map(x=>x.module),['a','b','d']);
    assert.deepEqual(j.path.map(x=>x.durationNs),[2e9,3e9,2e9]);
    const r=await f.run();assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/Estimated critical path: 7\.00s/);assert.match(r.stdout,/Workspace execution: 10\.00s/);
    assert.match(r.stdout,/current authored module dependencies/);
});
test('never mix historical sessions, sibling producer attempts or direct module profiles; show missing timing, not a fabricated complete path',async t=>{
    const f=await fixture(t);await f.complete();
    const next=f.sample('two','2026-12-25-002-check','2026-12-25T11:00:00Z');await f.add(next,4);
    await f.report(next,'b',4);
    // This has the same session but is not derived from the selected workspace command.
    await f.report({...next,instance:'other'},'a',99);
    await f.add({...next,instance:'direct',directory:'modules/d',attribution:{...next.attribution,module:'d'}},99);
    const j=await f.json();
    assert.equal(j.session,next.session);assert.equal(j.complete,false);assert.equal(j.knownCriticalPathNs,4e9);assert.equal(j.measuredModules,1);
    assert.deepEqual(j.missingModules.map(x=>x.module),['a','c','d','e']);
    assert.deepEqual(j.path.map(x=>x.durationNs),[null,4e9,null]);
    assert.equal((await f.json('--session',f.session)).complete,true);
    assert.match((await f.run()).stdout,/lower bound \(incomplete\)/);
});
test('failed, duplicate, renamed and missing reports cannot make complete estimates; --successful selects a successful producer',async t=>{
    const f=await fixture(t);await f.complete();
    const next=f.sample('two','2026-12-25-002-check','2026-12-25T11:00:00Z');await f.add(next,9,false);
    await f.report(next,'a',1,{},false);await f.report(next,'b',2);await f.report(next,'b',3,{instance:'duplicate'});
    await f.report(next,'c',2,{directory:'old/c'});await f.report(next,'d',1);
    const j=await f.json();
    assert.equal(j.complete,false);assert.equal(j.workspaceSucceeded,false);assert.equal(j.measuredModules,1);
    assert.deepEqual(j.unmatchedModules,['c']);
    assert.match(j.missingModules.find(x=>x.module==='a').reason,/failed/);
    assert.match(j.missingModules.find(x=>x.module==='b').reason,/multiple/);
    assert.equal((await f.json('--successful')).session,f.session);
});
test('invalid selection, no sample and cyclic or unknown current graph are explicit errors; ordinary profile stays historical-only',async t=>{
    const f=await fixture(t);
    assert.match((await f.run()).stderr,/No recorded workspace execution timing/);
    await f.complete();
    for(const args of [['--module','a'],['--full'],['--last','2'],['--sort','mean']]){
        const r=await f.run(...args);assert.notEqual(r.status,0);assert.match(r.stderr,/unfiltered module graph/);
    }
    await f.moduleFile('a',['d']);const cycle=await f.run();assert.notEqual(cycle.status,0);assert.match(cycle.stderr,/circular/);
    await f.moduleFile('a',['nonexistent']);const unknown=await f.run();assert.notEqual(unknown.status,0);assert.match(unknown.stderr,/Unknown dependency/);
    const ordinary=await runHistory(f.root,['profile','--json'],{loadProject:async()=>{throw Error('must not load current graph')}});
    assert.equal(ordinary.status,0,ordinary.stderr);
});

test('repeated workspace producer in the same session uses the latest exact attempt',async t=>{
    const f=await fixture(t);await f.complete();
    const later=f.sample('later',f.session,'2026-12-25T10:10:00Z');await f.add(later,4);
    await f.report(later,'e',3);
    const j=await f.json('--session',f.session);
    assert.equal(j.instance,'later');assert.equal(j.complete,false);assert.equal(j.measuredModules,1);
    assert.equal(j.knownCriticalPathNs,3e9);assert.deepEqual(j.path.map(x=>x.module),['e']);
});

test('critical path includes reports of each producer of the measured workspace step, never another occurrence',async t=>{
    const f=await fixture(t);
    const a=f.sample('one'),b=f.sample('two');
    const step='["check",[],1]';
    await f.add({...a,workspaceStep:step,startedNs:1e9},10);
    await f.add({...b,workspaceStep:step,startedNs:3e9},9);
    for(const [name,duration] of [['a',2],['b',3]])await f.report(a,name,duration);
    for(const [name,duration] of [['c',1],['d',2],['e',5]])await f.report(b,name,duration);
    await f.report(f.sample('unrelated'),'d',100);
    const j=await f.json();
    assert.equal(j.workspaceDurationNs,11e9);assert.equal(j.complete,true);
    assert.equal(j.knownCriticalPathNs,7e9);assert.equal(j.measuredModules,5);
    assert.deepEqual(j.instances,['one','two']);
});

test('critical path successful filtering cannot select only the successful producer of a failed step',async t=>{
    const f=await fixture(t);await f.complete();
    const session='2026-12-25-002-check',step='["check",[],1]';
    const a=f.sample('failed',session,'2026-12-25T11:00:01Z');
    const b=f.sample('passed',session,'2026-12-25T11:00:02Z');
    await f.add({...a,workspaceStep:step,startedNs:1e9},4,false);
    await f.add({...b,workspaceStep:step,startedNs:2e9},5);
    await f.report(b,'a',1);
    const j=await f.json();
    assert.equal(j.workspaceDurationNs,6e9);
    assert.equal(j.workspaceSucceeded,false);
    assert.equal(j.complete,false);
    assert.equal((await f.json('--successful')).session,f.session);
});

test('dependency model exceeding measured wall clock is explicitly diagnosed',async t=>{
    const f=await fixture(t);
    const a=f.sample('one'),b=f.sample('two');
    await f.add({...a,workspaceStep:'parallel',startedNs:1e9},3);
    await f.add({...b,workspaceStep:'parallel',startedNs:1e9},3);
    await f.report(a,'a',2);await f.report(b,'b',3);
    const j=await f.json();assert.equal(j.chainExceedsElapsed,true);
    assert.match((await f.run()).stdout,/Dependency-chain estimate exceeds measured elapsed time/);
});
