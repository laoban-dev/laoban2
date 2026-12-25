import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join,resolve,dirname} from 'node:path';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
const require=createRequire(import.meta.url);
const testFormats=require('@laoban/config-discovery').standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
const {valueOrThrow:ok}=require('@laoban/errors');
const {parseTemplate,resolveTemplates,extendTemplate,portablePath,injectionKeys,loadTemplateCatalog,loadFolderTemplateCatalog}=require('../src/index');
const fail=(r,p)=>assert.match(r.errors?.join('\n')??'',p);
const marker=s=>'$'+'{'+s+'}';
const base=resolve('catalog');
const def=(name,v={})=>ok(parseTemplate(testPaths,name,join(base,name,'template.yaml'),v,testFormats));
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
        fail(parseTemplate(testPaths,'a','a.yaml',{files},testFormats),/Invalid|Unsafe|inject/i);
    fail(parseTemplate(testPaths,'a','a.yaml',{initialise:{whenMissing:'x',files:[{file:'a',ownership:'managed'}]}},testFormats),/Invalid/);
});
test('registration uses declaration-relative references, right bias, reads aliases once, and rejects linked paths',async()=>{
    const root=join(base,'root.yaml'),parent=join(base,'parent','base.yaml');
    const data=new Map([[join(base,'parent','t.yaml'),{language:'parent'}],[join(base,'t.yaml'),{language:'typescript'}]]);
    const reads=[];
    const files={paths:testPaths,inspect:async p=>data.has(p)?'file':'directory',readBytes:async p=>{reads.push(p);return Buffer.from(JSON.stringify(data.get(p)));}};
    const c=(templates,inheritedBy)=>({otherFields:{templates},inheritedBy});
    const result=ok(await loadTemplateCatalog(files,[[parent,c({parent:'t.yaml',child:'t.yaml'})],[root,c({child:'t.yaml',alias:'t.yaml'})]],testFormats));
    assert.equal(result.effective.get('parent').language,'parent');
    assert.equal(result.effective.get('child').language,'typescript');
    assert.deepEqual(reads,[join(base,'parent','t.yaml'),join(base,'t.yaml')]);
    assert.equal(ok(await loadTemplateCatalog(files,[],testFormats)),undefined);
    assert.equal(ok(await loadTemplateCatalog(files,[[root,c({})]],testFormats)).effective.size,0);
    fail(await loadTemplateCatalog(files,[[root,c({x:'t.yaml'},true)]],testFormats),/guarded/);
    fail(await loadTemplateCatalog({...files,inspect:async()=> 'symlink'},[[root,c({x:'t.yaml'})]],testFormats),/non-linked/);
});
test('non-following entry inspection takes precedence over legacy target inspection',async()=>{
    const root=join(base,'root.yaml');
    const files={paths:testPaths,inspect:async()=> 'file',inspectEntry:async()=> 'symlink',readBytes:async()=>{assert.fail('must not read linked file');}};
    fail(await loadTemplateCatalog(files,[[root,{otherFields:{templates:{a:'link.yaml'}}}]],testFormats),/non-linked/);
});

test('folder catalogue: recursive implicit files, explicit source ownership, descriptor-free folders and safety',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-folder-templates-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const {localFileAccess}=require('@laoban/filesystem-local');
    const write=async(path,content)=>{const file=join(root,path);await mkdir(dirname(file),{recursive:true});await writeFile(file,content);};
    await write('templates/base/template.yaml','language: typescript\nfiles:\n  - file: renamed\n    target: renamed.txt\ninitialise:\n  whenMissing: src/index.ts\n  files:\n    - file: starter\n      target: src/index.ts\n');
    await write('templates/base/renamed','explicit');await write('templates/base/starter','initial');
    await write('templates/base/nested/.config','implicit');await write('templates/base/nested/other','implicit');
    await write('templates/plain/data','literal');await write('templates/README.md','catalogue documentation');
    const result=ok(await loadFolderTemplateCatalog(localFileAccess,root,'templates',testFormats));
    assert.deepEqual([...result.effective.keys()],['base','plain']);
    const base=result.effective.get('base');
    assert.deepEqual(base.files.map(f=>[f.target,f.ownership]),[['renamed.txt','managed'],['nested/.config','managed'],['nested/other','managed']]);
    assert.equal(base.initialise[0].files[0].target,'src/index.ts');
    assert.equal(result.effective.get('plain').files[0].target,'data');
    fail(await loadFolderTemplateCatalog(localFileAccess,root,'../outside',testFormats),/Unsafe/);
    fail(await loadFolderTemplateCatalog(localFileAccess,root,'missing',testFormats),/directory/);
    await write('templates/base/nested/module.laoban.yaml','unsafe');
    fail(await loadFolderTemplateCatalog(localFileAccess,root,'templates',testFormats),/Reserved/);
    await rm(join(root,'templates/base/nested/module.laoban.yaml'));
    try{await symlink(join(root,'templates/plain'),join(root,'templates/base/linked'),'junction');}
    catch(e){if(process.platform==='win32')return;throw e;}
    fail(await loadFolderTemplateCatalog(localFileAccess,root,'templates',testFormats),/ordinary template entry/);
});
