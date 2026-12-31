import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseManifest,parsePackage,commitMessage,containsChange,containsSupersession} from '../src';
import type {ChangeManifest} from '../src';
import {logicalKey,sameLogicalChange} from '../src/delivery/manifest';
import {deliveryCommitDetails} from '../src/delivery/commit-trailers';
import {parseReceipt} from '../src/delivery/receipt';
import type {Receipt} from '../src/delivery/receipt';
const base:ChangeManifest={version:1,project:'@test/project',baseRevision:'a'.repeat(40),thread:{id:'technical-debt',title:'Technical debt'},change:{id:'fix-archive',attempt:1}};
test('valid manifest, null snapshot provenance, strict structural and identifier validation',()=>{
    assert.deepEqual(parseManifest(base),base);
    assert.equal(parseManifest({...base,baseRevision:null,baseSnapshot:'review.zip'}).baseRevision,null);
    for(const p of [{...base,version:2},{...base,baseRevision:'HEAD'},{...base,baseRevision:null},{...base,extra:true},{...base,project:''},
        {...base,thread:{id:'../../tags',title:'x'}},{...base,thread:{id:'-bad',title:'x'}},{...base,change:{id:'a',attempt:0}},
        {...base,change:{id:'x\nOther: y',attempt:1}},{...base,change:{id:'a',attempt:1.5}}])assert.throws(()=>parseManifest(p),/Invalid change.yaml/);
});
test('strict ZIP membership and data-only commit message, exact history trailers',()=>{
    const bytes=(s:string)=>new TextEncoder().encode(s);
    const files=[{path:'change.yaml',bytes:bytes(JSON.stringify(base))},{path:'change.patch',bytes:bytes('patch')},{path:'commit.txt',bytes:bytes('fix: archive\n\nExplanation')}];
    const parse=(_f:string,b:Uint8Array):unknown=>JSON.parse(new TextDecoder().decode(b));
    const pack=parsePackage('delivery.zip',files,parse);
    assert.ok(pack);
    const msg=commitMessage(pack);
    assert.equal(containsChange([msg],base),true);
    assert.equal(containsChange([msg],{...base,change:{id:'fix-archive-more',attempt:1}}),false);
    assert.equal(containsChange([msg+'\nUnrelated paragraph'],base),false);
    assert.equal(containsChange([msg],{...base,thread:{id:'other',title:'Other'}}),false);
    assert.equal(parsePackage('review.zip',[{path:'README.md',bytes:bytes('hello')}],parse),undefined);
    for(const invalid of [files.slice(0,2),[...files,files[0]!],[...files,{path:'script.exe',bytes:bytes('x')}],
        files.map(f=>f.path==='commit.txt'?{...f,bytes:bytes('fix\n\nChange-Id: forged')}:f)])
        assert.throws(()=>parsePackage('bad.zip',invalid,parse));
});


test('supersedes is an optional, canonical, exact list of logical change identities',()=>{
    const m=parseManifest({...base,supersedes:['review/older','other/old']});
    assert.deepEqual(m.supersedes,['other/old','review/older']);
    for(const supersedes of ['review/older',null,[null],['review'],['review/old/extra'],['review/../old'],['Review/old'],['a/b\nSupersedes: x/y'],['review/older','review/older'],['technical-debt/fix-archive']])
        assert.throws(()=>parseManifest({...base,supersedes}),/supersedes/);
    assert.deepEqual(parseManifest({...base,supersedes:[]}).supersedes,[]);
    const msg=commitMessage({manifest:m,message:'feat: combine changes'});
    assert.equal(msg,'feat: combine changes\n\nDevelopment-Thread: technical-debt\nChange-Id: fix-archive\nChange-Attempt: 1\nSupersedes: other/old\nSupersedes: review/older\n');
    const target={...base,thread:{id:'review',title:'Review'},change:{id:'older',attempt:9}};
    assert.equal(containsSupersession([msg],target),true);
    assert.equal(containsChange([msg],target),false);
    assert.equal(containsSupersession([msg.replaceAll('\n','\r\n')],target),true);
    assert.equal(containsSupersession([msg],{...target,thread:{id:'wrong',title:'Wrong'}}),false);
    assert.equal(containsSupersession([msg],{...target,change:{id:'old',attempt:1}}),false);
    for(const invalid of ['Supersedes: review/older',msg+'\nUnrelated paragraph',msg.replace('Change-Attempt: 1','Change-Attempt: nonsense'),msg.replace('Change-Id: fix-archive','Change-Id: fix-archive\nChange-Id: other')])
        assert.equal(containsSupersession([invalid],target),false);
    assert.throws(()=>commitMessage({manifest:m,message:'feat: forged\n\nSupersedes: a/b'}),/reserved/);
    assert.throws(()=>commitMessage({manifest:m,message:'feat: forged\n\n  supersedes: a/b'}),/reserved/);
});


test('logical identity excludes attempt and title but includes project for delivery comparison',()=>{
    const retry={...base,thread:{...base.thread,title:'Renamed'},change:{...base.change,attempt:2}};
    assert.equal(logicalKey(retry),'technical-debt/fix-archive');
    assert.equal(sameLogicalChange(base,retry),true);
    assert.equal(sameLogicalChange(base,{...retry,project:'@other/project'}),false);
    assert.equal(sameLogicalChange(base,{...retry,change:{id:'different',attempt:1}}),false);
});

test('receipt validation preserves trusted fields and normalises the commit message',()=>{
    const receipt:Receipt={version:1,manifest:base,path:'incoming/change.zip',message:'fix: archive',head:'b'.repeat(40),tree:'c'.repeat(40),phase:'applied'};
    assert.equal(parseReceipt(undefined),undefined);
    assert.deepEqual(parseReceipt({...receipt,patchNumber:298}),{...receipt,patchNumber:298});
    assert.throws(()=>parseReceipt({...receipt,patchNumber:0}),/Invalid pending delivery receipt/);
    assert.deepEqual(parseReceipt({...receipt,message:'  fix: archive\r\n  '}),receipt);
    assert.deepEqual(parseReceipt({...receipt,phase:'verified'}),{...receipt,phase:'verified'});
    for(const invalid of [null,{...receipt,version:2},{...receipt,path:''},{...receipt,head:'HEAD'},{...receipt,tree:'short'},
        {...receipt,phase:'pending'},{...receipt,message:null},{...receipt,unexpected:true}])
        assert.throws(()=>parseReceipt(invalid),{message:'Invalid pending delivery receipt; inspect Git state before recovery'});
    assert.throws(()=>parseReceipt({...receipt,message:'fix: forged\n\nResolves: 1'}),{message:'Invalid commit.txt: supply a non-empty commit message without reserved delivery trailers'});
    assert.throws(()=>parseReceipt({...receipt,manifest:{...base,version:2}}),{message:'Invalid change.yaml: expected version 1, project, baseRevision (or null with baseSnapshot), thread id/title and change id/attempt'});
});

test('package retains opaque patch bytes and rejects empty patches and forged messages',()=>{
    const patch=new Uint8Array([0,255,13,10]);
    const encode=(text:string)=>new TextEncoder().encode(text);
    const members=[{path:'change.yaml',bytes:encode(JSON.stringify(base))},{path:'change.patch',bytes:patch},{path:'commit.txt',bytes:encode('fix: archive\r\n\r\nExplain')}];
    const parse=(_file:string,bytes:Uint8Array):unknown=>JSON.parse(new TextDecoder().decode(bytes));
    assert.deepEqual(parsePackage('change.zip',members,parse),{path:'change.zip',manifest:base,patch,message:'fix: archive\n\nExplain'});
    assert.throws(()=>parsePackage('change.zip',members.map(m=>m.path==='change.patch'?{...m,bytes:new Uint8Array()}:m),parse),{message:'Empty change.patch'});
    assert.throws(()=>parsePackage('change.zip',members.map(m=>m.path==='commit.txt'?{...m,bytes:encode('fix: archive\n\nDevelopment-Thread: forged')}:m),parse),{message:'Invalid commit.txt: supply a non-empty commit message without reserved delivery trailers'});
});

test('delivery provenance is structured, reserved and backward compatible',()=>{
    const intent={manifest:base,message:'fix: archive\n\nExplanation'};
    const provenance={patchNumber:298,filename:'delivery (1).zip'};
    const message=commitMessage(intent,provenance);
    assert.match(message,/Patch-Number: 298\nDelivery-Zip: delivery \(1\)\.zip\n$/);
    assert.deepEqual(deliveryCommitDetails(message),{thread:'technical-debt',change:'fix-archive',attempt:1,key:'technical-debt/fix-archive',message:intent.message,...provenance});
    assert.equal(deliveryCommitDetails(commitMessage(intent))?.patchNumber,undefined);
    for(const trailer of ['Patch-Number: 1','  delivery-zip: forged.zip'])
        assert.throws(()=>commitMessage({...intent,message:'fix: forged\n\n'+trailer}),/reserved/);
    assert.throws(()=>commitMessage(intent,{...provenance,filename:'bad\n.zip'}),/Invalid delivery provenance/);
});
