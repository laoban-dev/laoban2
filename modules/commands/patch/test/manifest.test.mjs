import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {parseManifest,parsePackage,commitMessage,containsChange,containsSupersession}=createRequire(import.meta.url)('../src/index');
const base={version:1,project:'@test/project',baseRevision:'a'.repeat(40),thread:{id:'technical-debt',title:'Technical debt'},change:{id:'fix-archive',attempt:1}};
test('valid manifest, null snapshot provenance, strict structural and identifier validation',()=>{
    assert.deepEqual(parseManifest(base),base);
    assert.equal(parseManifest({...base,baseRevision:null,baseSnapshot:'review.zip'}).baseRevision,null);
    for(const p of [{...base,version:2},{...base,baseRevision:'HEAD'},{...base,baseRevision:null},{...base,extra:true},{...base,project:''},
        {...base,thread:{id:'../../tags',title:'x'}},{...base,thread:{id:'-bad',title:'x'}},{...base,change:{id:'a',attempt:0}},
        {...base,change:{id:'x\nOther: y',attempt:1}},{...base,change:{id:'a',attempt:1.5}}])assert.throws(()=>parseManifest(p),/Invalid change.yaml/);
});
test('strict ZIP membership and data-only commit message, exact history trailers',()=>{
    const bytes=s=>new TextEncoder().encode(s);
    const files=[{path:'change.yaml',bytes:bytes(JSON.stringify(base))},{path:'change.patch',bytes:bytes('patch')},{path:'commit.txt',bytes:bytes('fix: archive\n\nExplanation')}];
    const parse=(_f,b)=>JSON.parse(new TextDecoder().decode(b));
    const pack=parsePackage('delivery.zip',files,parse);
    const msg=commitMessage(pack);
    assert.equal(containsChange([msg],base),true);
    assert.equal(containsChange([msg],{...base,change:{id:'fix-archive-more',attempt:1}}),false);
    assert.equal(containsChange([msg+'\nUnrelated paragraph'],base),false);
    assert.equal(containsChange([msg],{...base,thread:{id:'other',title:'Other'}}),false);
    assert.equal(parsePackage('review.zip',[{path:'README.md',bytes:bytes('hello')}],parse),undefined);
    for(const invalid of [files.slice(0,2),[...files,files[0]],[...files,{path:'script.exe',bytes:bytes('x')}],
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
    assert.match(msg,/Change-Attempt: 1\nSupersedes: other\/old\nSupersedes: review\/older\n$/);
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
