import {test} from 'node:test';
import assert from 'node:assert/strict';
import {releaseHistory,releaseTags,releaseNotesPrompt} from '../src';
import type {ChangeManifest,DeliveryHistoryRecord} from '../src';
import {commitMessage} from '../src/delivery/commit-trailers';
import {acquireReleaseHistory} from '../src/releases/acquire';

const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40),d='d'.repeat(40);
const manifest:ChangeManifest={version:1,project:'demo',baseRevision:a,thread:{id:'workers',title:'Workers'},change:{id:'setup',attempt:1}};
const old=commitMessage({manifest,message:'old delivery\n\nOriginal description'});
const modern=commitMessage({manifest:{...manifest,change:{id:'modern',attempt:1}},message:'modern'},{patchNumber:300,filename:'modern.zip'});
const history={head:d,complete:true,revisions:[{revision:d,parents:[c]},{revision:c,parents:[b]},{revision:b,parents:[a]},{revision:a,parents:[]}],
    commits:[{revision:d,message:'manual commit'}, {revision:c,message:modern},{revision:b,message:old},{revision:a,message:'initial'}]};
const tags=releaseTags([{tag:'v1.0.0',revision:a,date:'2026-12-30T12:00:00Z'},{tag:'v2.0.0',revision:b,date:'2026-12-31T12:00:00Z'}]);
const session=(number:number,fields:Record<string,unknown>,action='receive'):DeliveryHistoryRecord=>({
    session:'2026-12-31-'+number+'-patch-'+action,started:'2026-12-31T12:00:00Z',completed:'2026-12-31T12:01:00Z',
    succeeded:false,commandsSucceeded:false,evidenceSucceeded:true,invocation:null,
    completionMetadata:{delivery:{revision:b,patchCheck:true,manifest,...fields}}
});
const model=(sessions:readonly DeliveryHistoryRecord[])=>releaseHistory({history,tags,dirty:false,sessions});

test('exact integrated revision recovers recorded metadata even when check failed, without changing Git evidence',()=>{
    const row=session(1,{patchNumber:93,filename:'old.zip',check:false});
    const found=model([row]).patch(93);
    assert.equal(found.matches[0]?.commit.revision,b);
    assert.deepEqual(found.matches[0]?.firstReleases.map(r=>r.version),['2.0.0']);
    assert.equal(found.matches[0]?.commit.delivery?.patchNumber,undefined);
    assert.deepEqual(found.matches[0]?.commit.sessionProvenance,{patchNumber:93,filename:'old.zip',sessions:[row.session]});
    const data=model([row]).changes('1.0.0');
    assert.equal(data.commits[0]?.delivery,null);
    assert.match(releaseNotesPrompt(data),/Original description/);
    assert.match(releaseNotesPrompt(data),/old.zip/);
    assert.match(releaseNotesPrompt(data),/manual commit/);
    assert.equal(model([]).patch(93).matches.length,0);
});

test('only explicit values and exact matching integration evidence count',()=>{
    const records=[
        session(12,{filename:'no-number.zip'}),
        session(13,{patchNumber:13,filename:'ignored.zip',ignoredPresent:true}),
        session(14,{patchNumber:14,patchCheck:false}),
        session(15,{patchNumber:15,revision:b.slice(0,12)}),
        session(16,{patchNumber:16,revision:d}),
        session(17,{patchNumber:17,manifest:{...manifest,change:{id:'setup',attempt:2}}}),
        session(18,{patchNumber:18},'verify'),
        session(19,{patchNumber:19,revision:a,batch:{revision:b}}),
        session(20,{patchNumber:-20}),
        session(21,{patchNumber:21,manifest:{bad:true}}),
        session(22,{patchNumber:22,manifest:undefined,patchKey:'other/thing'})
    ];
    const m=model(records);
    for(const n of [12,13,14,15,16,17,18,19,20,21,22])assert.equal(m.patch(n).matches.length,0);
    assert.deepEqual(m.show('2.0.0').commits[0]?.sessionProvenance,{filename:'no-number.zip',sessions:[records[0]!.session]});
});

test('Git provenance wins; inconsistent observations leave missing fields unknown',()=>{
    const same=session(1,{patchNumber:100,filename:'same.zip'});
    const other=session(2,{patchNumber:101,filename:'same.zip'});
    const conflicting=session(3,{revision:c,manifest:undefined,patchNumber:301,filename:'wrong.zip'});
    const m=model([same,other,conflicting]);
    assert.equal(m.patch(100).matches.length,0);assert.equal(m.patch(101).matches.length,0);
    assert.deepEqual(m.show('2.0.0').commits[0]?.sessionProvenance,{filename:'same.zip',sessions:[same.session,other.session]});
    assert.equal(m.patch(300).matches[0]?.commit.sessionProvenance,undefined);
    assert.equal(m.patch(301).matches.length,0);
    assert.equal(model([same,session(4,{patchNumber:101,filename:'different.zip'})]).show('2.0.0').commits[0]?.sessionProvenance,undefined);
});

test('partial Git provenance is filled only by compatible session evidence',()=>{
    const partial=(message:string,records:readonly DeliveryHistoryRecord[])=>releaseHistory({
        history:{...history,commits:history.commits.map(commit=>commit.revision===c?{...commit,message}:commit)},tags,dirty:false,sessions:records
    });
    const row=session(1,{revision:c,manifest:undefined,patchNumber:300,filename:'modern.zip'});
    const numberOnly=modern.replace('Delivery-Zip: modern.zip\n','');
    assert.deepEqual(partial(numberOnly,[row]).patch(300).matches[0]?.commit.sessionProvenance,{filename:'modern.zip',sessions:[row.session]});
    const zipOnly=modern.replace('Patch-Number: 300\n','');
    assert.deepEqual(partial(zipOnly,[row]).patch(300).matches[0]?.commit.sessionProvenance,{patchNumber:300,sessions:[row.session]});
    const wrong=session(2,{revision:c,manifest:undefined,patchNumber:301,filename:'wrong.zip'});
    assert.equal(partial(numberOnly,[wrong]).patch(300).matches[0]?.commit.sessionProvenance,undefined);
});

test('live integrated progress can establish provenance but incomplete result alone cannot',()=>{
    const row=session(1,{patchNumber:93,filename:'old.zip'});
    const incomplete={...row,completed:null,succeeded:null,commandsSucceeded:null,evidenceSucceeded:null};
    assert.equal(model([incomplete]).patch(93).matches.length,0);
    const progress={...incomplete,liveDelivery:{revision:b,patchCheck:true,manifest,patchNumber:93,filename:'old.zip'}};
    assert.equal(model([progress]).patch(93).matches[0]?.commit.revision,b);
});

test('session acquisition failure does not discard Git evidence',async()=>{
    const m=await acquireReleaseHistory({head:async()=>d,status:async()=>'',releaseTags:async()=>tags,revisionHistory:async()=>history,
        deliverySessions:async()=>{throw Error('session directory unreadable');}},'.');
    assert.equal(m.changes('1.0.0').sessionEvidence,'unavailable');
    assert.equal(m.changes('1.0.0').commits.length,3);
    assert.equal(m.patch(300).matches.length,1);
});
