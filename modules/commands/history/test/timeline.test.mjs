import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {runHistory} from '../test-support/history-fixture.mjs';
const {localObservationStore:createObservationStore}=createRequire(import.meta.url)('@laoban/node-session');
const observationFiles=createRequire(import.meta.url)('@laoban/filesystem-local');
const localObservationStore=root=>createObservationStore(root,{paths:observationFiles.nativePathOperations,inspect:observationFiles.inspectLocalPath,list:observationFiles.readLocalDirectoryEntries,readBytes:observationFiles.readLocalBinaryFile});

test('timeline reads recorded intervals without current YAML or graph; JSON, full detail and explicit historical selection',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-timeline-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    const store=localObservationStore(join(root,'.laoban'));
    const session='2026-12-25-001-test';
    const identity={schemaVersion:1,session,invocation:'test',script:'test',step:2,directory:'.',workspaceStep:'two',
        finishedAt:'2026-12-25T10:00:00Z',attribution:{project:'demo',module:null,component:null}};
    const add=async(id,start,duration,success=true,overrides={})=>{
        const r={...identity,instance:id,...overrides};
        await store.appendProfile({...r,startedNs:start*1e9,durationNs:duration*1e9});
        await store.appendStatus({...r,succeeded:success,exitCode:success?0:1,errors:[],warnings:[]});return r;
    };
    const a=await add('a',5,10),b=await add('b',7,3);
    for(const [r,name] of [[a,'alpha'],[a,'beta'],[b,'slow']]){
        const {workspaceStep,...parent}=r;
        const report={...parent,instance:r.instance+':'+name,directory:'modules/'+name,attribution:{...r.attribution,module:name},
            reportSource:{instance:r.instance,project:'demo',module:null,file:'report.json'}};
        await store.appendStatus({...report,succeeded:true,exitCode:0,errors:[],warnings:[]});
        await store.appendProfile({...report,durationNs:1e9});
    }
    const later='2026-12-25-002-test';
    await add('failed',8,4,false,{session:later,finishedAt:'2026-12-25T11:00:00Z'});
    const run=(...args)=>runHistory(root,['profile','--timeline','--script','test',...args],{loadProject:async()=>{throw Error('must not read graph');}});
    const r=await run('--successful','--json');assert.equal(r.status,0,r.stderr);
    const j=JSON.parse(r.stdout);assert.equal(j.session,session);assert.equal(j.durationNs,10e9);assert.equal(j.peakConcurrency,2);
    assert.deepEqual(j.groups.map(g=>[g.group,g.startNs,g.finishNs,g.modules]),[[1,0,10e9,['alpha','beta']],[2,2e9,5e9,['slow']]]);
    const text=await run('--session',session,'--full');assert.equal(text.status,0,text.stderr);
    assert.match(text.stdout,/peak concurrent groups: 2/);assert.match(text.stdout,/\[#{32}\]/);assert.match(text.stdout,/2\.00s/);
    assert.match(text.stdout,/Group 1: a\n  alpha\n  beta/);
    const summary=await run('--session',session);assert.equal(summary.status,0,summary.stderr);
    assert.ok(text.stdout.startsWith('Recorded group members and instance identities:'));
    assert.ok(text.stdout.endsWith(summary.stdout),'full output must end with the entire timeline summary');
    assert.doesNotMatch(summary.stdout,/Recorded group members/);
    assert.deepEqual(JSON.parse((await run('--successful','--full','--json')).stdout),j);

    assert.equal(JSON.parse((await run('--json')).stdout).session,later);
    for(const args of [['--critical-path'],['--module','alpha'],['--folder','modules'],['--sort','last'],['--last','2']]){
        const invalid=await run(...args);assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/--timeline requires/);
    }
    const old={...identity,session:'2026-12-25-003-test',instance:'legacy',finishedAt:'2026-12-25T12:00:00Z'};
    delete old.workspaceStep;await store.appendProfile({...old,durationNs:1e9});
    const unavailable=await run('--session',old.session);assert.notEqual(unavailable.status,0);assert.match(unavailable.stderr,/no monotonic interval data/);
});
