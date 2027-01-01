import {test} from 'node:test';
import assert from 'node:assert/strict';
import {acquireReleaseHistory,releaseHistory,releaseTags,releaseNotesPrompt} from '../src';
import type {ReleaseAccess,ReleaseTag} from '../src';
import {commitMessage,deliveryCommitDetails} from '../src/delivery/commit-trailers';
import type {ChangeManifest} from '../src';

const manifest:ChangeManifest={version:1,project:'demo',baseRevision:null,baseSnapshot:'review.zip',
    thread:{id:'workers',title:'Workers'},change:{id:'setup',attempt:2},supersedes:['old/setup'],
    resolves:[{number:1,session:'2026-12-30-001-patch-receive',key:'old/setup'}]};
const delivery=commitMessage({manifest,message:'feat: worker setup\n\nInstall from one command.'},{patchNumber:300,filename:'worker setup.zip'});
const legacy=commitMessage({manifest,message:'fix: old change\n\nLegacy description'});
const tag=(tag:string,revision:string,date='2026-12-31T12:00:00Z'):ReleaseTag=>({tag,revision,date});
const tags=releaseTags([tag('v1.0.0','a'),tag('v2.0.0-alpha.1','c'),tag('v2.0.0','d'),tag('v9.0.0','other'),tag('vnot-release','e'),tag('v01.0.0','e')]);
const revisions=[{revision:'e',parents:['d']},{revision:'d',parents:['c']},{revision:'c',parents:['b']},
    {revision:'b',parents:['a']},{revision:'a',parents:[]},{revision:'other',parents:['a']}];
const commits=[{revision:'e',message:'docs: manual change\n\nDocumentation details'},{revision:'d',message:delivery},
    {revision:'c',message:'refactor: ordinary code'},{revision:'b',message:legacy},{revision:'a',message:'first'},
    {revision:'other',message:'unrelated release branch'}];
const model=releaseHistory({history:{head:'e',complete:true,revisions,commits},tags,dirty:false});

test('release tags are SemVer only; current changes and historical comparisons use ancestry',()=>{
    assert.equal(model.history().releases.length,4);
    assert.equal(model.history().releases.find(t=>t.version==='9.0.0')?.reachableFromHead,false);
    assert.deepEqual(model.changes().commits.map(c=>c.revision),['e']);
    assert.deepEqual(model.show('2.0.0').commits.map(c=>c.revision),['d']);
    assert.deepEqual(model.changes('1.0.0').commits.map(c=>c.revision),['e','d','c','b']);
    assert.deepEqual(model.show('9.0.0').commits.map(c=>c.revision),['other']);
    assert.throws(()=>model.changes('9.0.0'),/not an ancestor/);
    assert.throws(()=>model.show('6.0.0'),/Unknown local release/);
});
test('manual and older deliveries remain in the full prompt, including descriptions and relationships',()=>{
    const data=model.changes('1.0.0'),prompt=releaseNotesPrompt(data);
    assert.equal(data.commits[0]?.delivery,null);
    assert.equal(data.commits[3]?.delivery?.patchNumber,undefined);
    assert.match(prompt,/Documentation details/);
    assert.match(prompt,/Legacy description/);
    assert.match(prompt,/Install from one command/);
    assert.match(prompt,/worker setup.zip/);
    assert.match(prompt,/old\/setup/);
    assert.deepEqual(data.commits[1]?.delivery?.supersedes,['old/setup']);
    assert.match(data.commits[1]?.delivery?.resolves?.[0]??'',/2026-12-30-001-patch-receive/);
    assert.equal(deliveryCommitDetails(delivery.replaceAll('\n','\r\n'))?.message,'feat: worker setup\n\nInstall from one command.');
    assert.equal(deliveryCommitDetails(delivery.replace('Delivery-Zip: worker setup.zip\n',''))?.patchNumber,300);
});
test('patch lookup follows exact commit ancestry rather than tag version or date',()=>{
    const found=model.patch(300);
    assert.equal(found.matches.length,1);
    assert.deepEqual(found.matches[0]?.firstReleases.map(t=>t.version),['2.0.0']);
    assert.equal(found.matches[0]?.commit.revision,'d');
    assert.equal(model.patch(999).matches.length,0);
    assert.equal(model.patch(999).commitsWithoutPatchNumber,5);
});
test('first release, exact tagged HEAD, shallow history and divergent release candidates',()=>{
    const snapshot={history:{head:'d',complete:false,revisions,commits},tags,dirty:true};
    const first=releaseHistory({...snapshot,tags:[]}).changes();
    assert.equal(first.baseline,null);
    assert.equal(first.complete,false);
    assert.equal(first.dirty,true);
    assert.equal(first.commits.length,4);
    assert.deepEqual(releaseHistory(snapshot).changes().commits,[]);
    const alias=releaseHistory({...snapshot,tags:releaseTags([...tags,tag('v2.1.0','d')])});
    assert.equal(alias.patch(300).matches[0]?.firstReleases.length,2);
    assert.equal(alias.changes().baselineAlternatives.length,1);
});
test('acquisition reuses HEAD history and reads only distinct off-branch release histories',async()=>{
    const reads:string[]=[];
    const access:ReleaseAccess={head:async()=> 'e',status:async()=>'',releaseTags:async()=>tags,
        revisionHistory:async(_directory,head)=>{
            reads.push(head);
            const included=(revision:string)=>head==='e'?revision!=='other':['a','other'].includes(revision);
            return {head,complete:true,revisions:revisions.filter(r=>included(r.revision)),commits:commits.filter(c=>included(c.revision))};
        }};
    const acquired=await acquireReleaseHistory(access,'.');
    assert.deepEqual(reads,['e','other']);
    assert.deepEqual(acquired.show('9.0.0').commits.map(c=>c.revision),['other']);
});

test('failed acquisition waits for every started Git read before returning the original error',async()=>{
    const failure=Error('Git repository unavailable');
    let releaseTags!:()=>void,releaseStatus!:()=>void;
    const tagsPending=new Promise<void>(resolve=>{releaseTags=resolve;});
    const statusPending=new Promise<void>(resolve=>{releaseStatus=resolve;});
    const access:ReleaseAccess={head:async()=>{throw failure;},
        releaseTags:async()=>{await tagsPending;return tags;},
        status:async()=>{await statusPending;return '';},
        revisionHistory:async()=>{assert.fail('must not read history after acquisition failed');}};
    let completed=false;
    const acquisition=acquireReleaseHistory(access,'.');
    const outcome=acquisition.then(()=>{completed=true;},error=>{completed=true;return error;});
    const nextTurn=()=>new Promise<void>(resolve=>setImmediate(resolve));
    try{
        await nextTurn();assert.equal(completed,false,'tags and status are still reading');
        releaseTags();await nextTurn();assert.equal(completed,false,'status is still reading');
    }finally{releaseTags();releaseStatus();}
    assert.equal(await outcome,failure);
});

test('merge after independent releases reports ambiguous baseline and allows explicit comparison',()=>{
    const merge={revision:'merge',parents:['d','other']};
    const merged=releaseHistory({history:{head:merge.revision,complete:true,revisions:[merge,...revisions],
        commits:[{revision:'merge',message:'merge branch'},...commits]},tags,dirty:false});
    const changes=merged.changes();
    assert.equal(changes.baseline?.version,'2.0.0');
    assert.deepEqual(changes.baselineAlternatives.map(t=>t.version),['9.0.0']);
    assert.deepEqual(changes.commits.map(c=>c.revision),['merge','other']);
    assert.deepEqual(merged.changes('9.0.0').commits.map(c=>c.revision),['merge','d','c','b']);
});
