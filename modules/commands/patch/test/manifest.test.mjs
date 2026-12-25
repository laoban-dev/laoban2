import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {parseManifest,parsePackage,commitMessage,containsChange}=createRequire(import.meta.url)('../src/index');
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
