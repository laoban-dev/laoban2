import {assessVerification} from '../../src/planner/failures';
import {revisionAncestry} from '../../src/planner/history';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {restartContext,restartThread} from '../../src/task-handover';
import type {TaskPatch} from '../../src/task-activity';
import type {ThreadView} from '../../src/threads/registry';

const thread:ThreadView={id:'workers',title:'Workers',state:'active'};
const make=(n:number,key='workers/change-'+n):TaskPatch=>({key,number:n,session:'2026-12-28-'+String(n).padStart(3,'0')+'-patch-receive',
    filename:'patch-'+n+'.zip',state:n===1?'check failed':'verified',message:'commit message '+n,started:null,completed:null});
test('restart context bounds historical rows but keeps all current attention, never invents work from history',()=>{
    const history=[make(99,'other/change'),...Array.from({length:12},(_,i)=>make(i+1))];
    const items=Array.from({length:12},(_,i)=>({thread:'workers',filename:'outstanding-'+i+'.zip',state:'ready'}));
    const view:Parameters<typeof restartContext>[0]={history,items:[...items,{thread:'other',filename:'unrelated.zip',state:'ready'}],
        links:[],resolutions:[],threadDeliveries:new Map(),revision:'a'.repeat(40),check:'passed',dirty:false};
    const prompt=restartContext(view,thread),[past,current]=prompt.split('### Current outstanding work for this task');
    assert.match(past??'',/commit message 1\n/);assert.match(past??'',/commit message 10\n/);
    assert.doesNotMatch(past??'',/commit message 11|commit message 99/);
    assert.doesNotMatch(current??'',/patch-1\.zip|unrelated\.zip/);
    assert.equal(current?.match(/outstanding-\d+\.zip/g)?.length,12);
});
test('restart selector resolves exact IDs before literal case-insensitive titles and does not interpret regular expressions',()=>{
    const second:ThreadView={id:'second',title:'Workers',state:'active'};
    assert.equal(restartThread([thread,second],'workers'),thread);
    assert.throws(()=>restartThread([thread,second],'Workers'),/Ambiguous/);
    assert.throws(()=>restartThread([thread],'work.*'),/Unknown/);
    assert.equal(restartThread([thread],'WORKERS'),thread);
    assert.throws(()=>restartThread([{...thread,state:'closed'}],'workers'),/closed/);
});

test('ignored work stays historical, but a response in another thread cannot hide an unresolved target',()=>{
    const failed=make(1);
    const resolution={targetSession:failed.session,key:failed.key,number:1,filename:failed.filename,task:'workers',copied:false,ignored:true,
        session:'2026-12-28-020-task-ignore',started:null,completed:null};
    const unresolved=make(2),responseManifest={version:1 as const,project:'example',baseRevision:'a'.repeat(40),
        thread:{id:'other',title:'Other'},change:{id:'fix',attempt:1}};
    const view:Parameters<typeof restartContext>[0]={history:[failed,unresolved],resolutions:[resolution],threadDeliveries:new Map(),
        revision:'a'.repeat(40),check:'failed',dirty:false,
        items:[{thread:'workers',filename:failed.filename,state:'check failed',number:1,key:failed.key,session:failed.session,investigationResult:{state:'ignored',ignored:resolution,request:undefined,noChange:undefined,unconfirmed:undefined}},
            {thread:'workers',filename:unresolved.filename,state:'check failed',number:2,key:unresolved.key,session:unresolved.session},
            {thread:'other',change:'fix',attempt:1,filename:'response.zip',state:'ready'}],
        links:[{target:{number:2,key:unresolved.key,session:unresolved.session},response:{manifest:responseManifest,filename:'response.zip',state:'new'},state:'received — new'}]};
    const current=restartContext(view,thread).split('### Current outstanding work for this task')[1]?.split('### Recent resolution activity')[0];
    assert.match(current??'',/patch-2\.zip/);assert.doesNotMatch(current??'',/patch-1\.zip|response\.zip/);
});
test('restart does not invent a scoped resolution absent from the planner queue',()=>{
    const failed=make(1),revision='a'.repeat(40);
    const view:Parameters<typeof restartContext>[0]={history:[failed],items:[{thread:thread.id,filename:failed.filename,
        state:'check failed',number:failed.number,key:failed.key,session:failed.session,checkedRevision:revision,failureIds:['test:A']}],
        links:[],resolutions:[],threadDeliveries:new Map(),revision,check:'failed',dirty:false,
        plan:{verificationAssessment:assessVerification([],revisionAncestry({head:'checked',complete:true,revisions:[]})),investigationAssessments:[],head:revision,headVerification:'failed',outstandingChecks:[],verified:[],failures:[],corrections:[],pendingCorrections:[],
            investigationQueue:[],rebases:[],ignoredRebases:[],unverified:[],historicalSessions:[],recommended:[]}};
    const current=restartContext(view,thread).split('### Current outstanding work for this task')[1];
    assert.match(current??'',/Needs attention: #1/);
    assert.match(current??'',/laoban admin log --failure --session/);
    assert.doesNotMatch(current??'',/task resolve 1/);
});
