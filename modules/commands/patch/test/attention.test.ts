import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verificationEvidence,unresolvedVerification} from '../src/attention';
import type {VerificationState} from '../src/attention';
import type {SessionHistoryRecord} from '@laoban/session';

test('proof projection respects ancestry, newer definitive failures and inconclusive checks',async()=>{
    const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40),d='d'.repeat(40);
    const graph=new Set([a+b,a+c,b+c,d+c]);
    const ancestor=async(x:string,y:string)=>graph.has(x+y);
    const ev=(revision:string,state:VerificationState,session:string)=>({revision,state,session});
    let r=await unresolvedVerification([ev(b,'passed','2'),ev(a,'failed','1'),ev(d,'failed','0')],c,ancestor);
    assert.deepEqual(r.rows.map(x=>x.revision),[d]);assert.equal(r.current,'unverified');
    r=await unresolvedVerification([ev(b,'inconclusive','3'),ev(b,'failed','2'),ev(b,'passed','1')],b,ancestor);
    assert.equal(r.current,'failed');assert.equal(r.rows.length,1);
    r=await unresolvedVerification([ev(b,'passed','2'),ev(a,'failed','1')],b,ancestor);
    assert.equal(r.current,'passed');assert.deepEqual(r.rows,[]);
});

test('ordinary dirty, moving and filtered checks are not whole-project revision proof',()=>{
    const a='a'.repeat(40),b='b'.repeat(40);
    const git=(sha:string,dirty=false)=>({kind:'repository',commitSha:sha,commitMessage:'test',dirty,changedFiles:dirty?['file']:[]});
    const session=(id:string,selection:object,start:object,end:object):SessionHistoryRecord=>({session:id,started:null,completed:'2026-12-25T00:00:00Z',succeeded:true,commandsSucceeded:null,evidenceSucceeded:null,
        invocation:{metadata:{command:'check',selection,git:start}},completionMetadata:{git:end}});
    assert.equal(verificationEvidence([
        session('dirty',{all:true},git(a,true),git(a)),
        session('moved',{all:true},git(a),git(b)),
        session('filtered',{all:true,module:'a'},git(a),git(a)),
        session('make',{},git(a),git(a)),
        session('clean',{all:true},git(a),git(a))
    ]).map(x=>x.session).join(','),'clean');
});

test('worker revision evidence remains definitive after the developer HEAD moves',()=>{
    const a='a'.repeat(40),b='b'.repeat(40);
    const git={kind:'repository',commitSha:b,commitMessage:'newer',dirty:false,changedFiles:[]};
    const session=(id:string,delivery:{check:boolean;revision:string;headMoved:boolean;workerDispatch:boolean;workerRevision?:string}):SessionHistoryRecord=>({session:id,started:null,completed:'2026-12-26T00:00:00Z',succeeded:delivery.check,commandsSucceeded:null,evidenceSucceeded:null,
        invocation:{metadata:{command:'patch',git}},completionMetadata:{git,delivery}});
    const records=verificationEvidence([
        session('verified',{revision:a,check:true,headMoved:false,workerDispatch:true,workerRevision:a}),
        session('lost',{revision:a,check:false,headMoved:true,workerDispatch:true})
    ]);
    assert.deepEqual(records.map(r=>[r.session,r.state]).sort(),[['lost','inconclusive'],['verified','passed']]);
});


test('shared batch check is proof at its actual checked revision, never at an intermediate commit',async()=>{
    const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40);
    const batch={revision:b,session:'last',members:[{revision:a,filename:'first.zip',session:'first'},{revision:b,filename:'last.zip',session:'last'}]};
    const git={kind:'repository',commitSha:b,commitMessage:'batch',dirty:false,changedFiles:[]};
    const session=(id:string,revision:string,check:boolean):SessionHistoryRecord=>({session:id,started:null,completed:'2026-12-26T00:00:00Z',succeeded:check,commandsSucceeded:null,evidenceSucceeded:null,
        invocation:{metadata:{command:'patch',git}},completionMetadata:{git,delivery:{revision,check,batch,headMoved:false}}});
    const ancestors=new Set([a+b,a+c,b+c]);const ancestor=async(x:string,y:string)=>ancestors.has(x+y);
    const evidence=verificationEvidence([session('first',a,true),session('last',b,true)]);
    assert.deepEqual(evidence.map(e=>e.state),['passed','passed']);
    assert.equal((await unresolvedVerification(evidence,a,ancestor)).current,'unverified');
    assert.equal((await unresolvedVerification(evidence,b,ancestor)).current,'passed');
    assert.equal((await unresolvedVerification(verificationEvidence([session('first',a,true)]),b,ancestor)).current,'unverified');
    const laterFailure=await unresolvedVerification([{revision:b,state:'failed'},...evidence],b,ancestor);
    assert.equal(laterFailure.current,'failed');assert.deepEqual(laterFailure.rows.map(e=>e.revision),[b]);
    const failed=verificationEvidence([session('first',a,false),session('last',b,false)]);
    assert.deepEqual((await unresolvedVerification(failed,b,ancestor)).rows.map(e=>e.revision).sort(),[a,b]);
    assert.deepEqual((await unresolvedVerification([{revision:c,state:'passed'},...failed],c,ancestor)).rows,[]);
});
