import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join,resolve,dirname} from 'node:path';
const require=createRequire(import.meta.url);
const {valueOrThrow:ok}=require('@laoban/errors');
const {parseTemplate,resolveTemplates,extendTemplate,portablePath,injectionKeys,loadTemplateCatalog}=require('../src/index');
const fail=(r,p)=>assert.match(r.errors?.join('\n')??'',p);
const marker=s=>'$'+'{'+s+'}';
const base=resolve('catalog');
const def=(name,v={})=>ok(parseTemplate(name,join(base,name,'template.yaml'),v));
const catalog=(...ds)=>resolveTemplates(new Map(ds.map(d=>[d.name,d])));
test('parent-first inheritance resolves every definition, retains declaring source, and overrides language without mutating input',()=>{
    const a=def('a',{language:'typescript',files:['a.txt']});
    const b=def('b',{parent:'a',files:[{file:'b.json',parse:'json'}]});
    const c=def('c',{parent:'b',language:'other',initialise:{whenMissing:'src/index.ts',files:['starter.ts']}});
    const before=JSON.stringify([a,b,c]);
    const result=ok(catalog(c,b,a)).effective.get('c');
    assert.deepEqual(result.lineage,['a','b','c']);
    assert.equal(result.language,'other');
    assert.deepEqual(result.files.map(f=>f.source),[join(base,'a','a.txt'),join(base,'b','b.json')]);
    assert.equal(result.initialise[0].files[0].ownership,'create-if-missing');
    assert.equal(JSON.stringify([a,b,c]),before);
    assert.deepEqual(ok(catalog(a,b,c)).effective,ok(catalog(c,a,b)).effective);
});
test('inheritance fold composition for all combinations of language and optional files',()=>{
    const variants=[{}, {language:'ts'}, {language:'hs'}, {files:['1']},{initialise:{whenMissing:'sentinel',files:['hello']}}];
    for(const x of variants)for(const y of variants)for(const z of variants){
        const a=def('a',x),b=def('b',{...y,parent:'a'}),c=def('c',{...z,parent:'b'});
        const effective=ok(catalog(c,a,b)).effective;
        assert.deepEqual(effective.get('c'),extendTemplate(extendTemplate(extendTemplate(undefined,a),b),c));
        assert.deepEqual(effective.get('c'),extendTemplate(effective.get('b'),c));
        assert.deepEqual(effective.get('c').files,[...a.files,...b.files,...c.files]);
        assert.equal(effective.get('c').language,c.language??b.language??a.language);
    }
});
test('missing, self and disconnected cycles fail, no partial catalogue',()=>{
    fail(catalog(def('a',{parent:'missing'})),/missing parent missing/);
    fail(catalog(def('a',{parent:'a'})),/cycle.*a.*a/i);
    fail(catalog(def('ok'),def('a',{parent:'b'}),def('b',{parent:'a'})),/cycle.*a.*b.*a/i);
});
test('portable targets, source names, injection paths and file schema are strict',()=>{
    for(const p of ['','/abs','../a','a/../b','a//b','C:/path','a\\b','x.','x ','CON.txt','a/LPT1','a\u0000b','.git/config','foo/module.laoban.yaml'])
        fail(portablePath(p,true),/Unsafe|Reserved/);
    assert.equal(ok(portablePath('src/@scope_name.ts',true)),'src/@scope_name.ts');
    assert.deepEqual(ok(injectionKeys('dependencies."@a/b.c"')),['dependencies','@a/b.c']);
    assert.deepEqual(ok(injectionKeys('')),[]);
    for(const p of ['a..b','a.','__proto__','a.constructor','"prototype"','a[0]'])fail(injectionKeys(p),/Invalid|Unsafe/);
    for(const files of [[{file:'../outside'}],[{file:'a',parse:'xml'}],[{file:'a',inject:[{from:'x',to:''}]}],[{file:'a',parse:'json',inject:[{from:'x',to:'__proto__'}]}],[{file:'a',target:marker('broken')} ,{file:'b',ownership:'unknown'}]])
        fail(parseTemplate('a','a.yaml',{files}),/Invalid|Unsafe|inject/i);
    fail(parseTemplate('a','a.yaml',{initialise:{whenMissing:'x',files:[{file:'a',ownership:'managed'}]}}),/Invalid/);
});
test('registration uses declaration-relative references, right bias, reads aliases once, and rejects linked paths',async()=>{
    const root=join(base,'root.yaml'),parent=join(base,'parent','base.yaml');
    const data=new Map([[join(base,'parent','t.yaml'),{language:'parent'}],[join(base,'t.yaml'),{language:'typescript'}]]);
    const reads=[];
    const files={inspect:async p=>data.has(p)?'file':'directory',readBytes:async p=>{reads.push(p);return Buffer.from(JSON.stringify(data.get(p)));}};
    const c=(templates,inheritedBy)=>({otherFields:{templates},inheritedBy});
    const result=ok(await loadTemplateCatalog(files,[[parent,c({parent:'t.yaml',child:'t.yaml'})],[root,c({child:'t.yaml',alias:'t.yaml'})]]));
    assert.equal(result.effective.get('parent').language,'parent');
    assert.equal(result.effective.get('child').language,'typescript');
    assert.deepEqual(reads,[join(base,'parent','t.yaml'),join(base,'t.yaml')]);
    assert.equal(ok(await loadTemplateCatalog(files,[])),undefined);
    assert.equal(ok(await loadTemplateCatalog(files,[[root,c({})]])).effective.size,0);
    fail(await loadTemplateCatalog(files,[[root,c({x:'t.yaml'},true)]]),/guarded/);
    fail(await loadTemplateCatalog({...files,inspect:async()=> 'symlink'},[[root,c({x:'t.yaml'})]]),/non-linked/);
});
test('non-following entry inspection takes precedence over legacy target inspection',async()=>{
    const root=join(base,'root.yaml');
    const files={inspect:async()=> 'file',inspectEntry:async()=> 'symlink',readBytes:async()=>{assert.fail('must not read linked file');}};
    fail(await loadTemplateCatalog(files,[[root,{otherFields:{templates:{a:'link.yaml'}}}]]),/non-linked/);
});
