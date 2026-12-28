import {test} from 'node:test';
import assert from 'node:assert/strict';
import {errors,value,isErrors} from '@laoban/errors';
import {loadWorkspace} from '@laoban/module-discovery';
import type {LoadedWorkspace} from '@laoban/module-discovery';
import type {TemplateCatalog,TemplateDefinition,TemplateFile} from '@laoban/template-config';
import {currentCatalogueDeclaration,currentCatalogueExclusion,discoverCurrentCatalogue} from '../src/migration-current-template-inventory';
import type {AcquiredFile} from '../src/migration-source-access';
import {inventoryFixture,root,paths} from '../test-support/migration-inventory-fixture';

const currentPath=root+'/.laoban/laoban.yaml';
const unavailable=async()=>errors('cannot load workspace');
const rootEvidence=(state:AcquiredFile['file']['state']):AcquiredFile=>({file:{path:'.laoban/laoban.yaml',state},diagnostics:[]});

test('folder catalogue sorts entries, skips ordinary files and retains missing versus invalid candidates on workspace failure',async()=>{
    const f=inventoryFixture();
    f.doc('.laoban/catalogue/z/template.yaml',{files:[]});
    f.put('.laoban/catalogue/a','directory');f.put('.laoban/catalogue/link','symlink');
    f.put('.laoban/catalogue/README.md','file');
    const declaration=currentCatalogueDeclaration(paths,currentPath,'catalogue');
    assert.deepEqual(currentCatalogueExclusion(f.source,root,declaration),[root+'/.laoban/catalogue']);
    for(const name of ['..','../../outside'])assert.deepEqual(currentCatalogueExclusion(f.source,root,currentCatalogueDeclaration(paths,currentPath,name)),[]);
    const result=await discoverCurrentCatalogue(f.source,paths,root,currentPath,rootEvidence('valid'),declaration,unavailable);
    assert.equal(result.currentComplete,false);
    assert.deepEqual(result.templates.map(t=>[t.name,t.state]),[['a','unresolved'],['link','invalid'],['z','unresolved']]);
    assert.deepEqual(result.diagnostics.map(d=>[d.code,d.path]),[['invalid-current-template','.laoban/catalogue/link/template.yaml'],['current-workspace-validation','.laoban/laoban.yaml']]);
    assert.deepEqual(f.reads,[root+'/.laoban/catalogue/z/template.yaml']);
});

test('explicit registrations keep insertion order and report malformed, missing and escaping paths independently',async()=>{
    const f=inventoryFixture();
    f.doc('.laoban/good.yaml',{});
    const declaration=currentCatalogueDeclaration(paths,currentPath,{z:'good.yaml',bad:false,a:'missing.yaml',outside:'../../secret.yaml'});
    const result=await discoverCurrentCatalogue(f.source,paths,root,currentPath,rootEvidence('valid'),declaration,unavailable);
    assert.deepEqual(result.templates.map(t=>[t.name,t.state]),[['z','unresolved'],['a','invalid'],['outside','invalid']]);
    assert.deepEqual(result.diagnostics.map(d=>d.code),['invalid-current-template','missing-current-template','read-failed','current-workspace-validation']);
    assert.deepEqual(f.reads,[root+'/.laoban/good.yaml']);
    assert.ok(!f.inspected.includes('/secret.yaml'));
});

test('orphan directories are consulted only for absent registrations and invalid root; scan failures do not prevent next folder',async()=>{
    const f=inventoryFixture();
    f.put('.laoban/templates','directory');f.failedLists.add(root+'/.laoban/templates');
    f.put('.laoban/templates2/z','directory');f.doc('.laoban/templates2/a/template.yaml',{});
    f.put('.laoban/templates2/linked','symlink');
    const noLoad=async()=>assert.fail('invalid root must not load workspace');
    const absent=currentCatalogueDeclaration(paths,currentPath,undefined);
    const result=await discoverCurrentCatalogue(f.source,paths,root,currentPath,rootEvidence('invalid'),absent,noLoad);
    assert.deepEqual(result.templates.map(t=>[t.name,t.state]),[['a','unresolved'],['z','unresolved']]);
    assert.deepEqual(result.diagnostics.map(d=>d.code),['scan-failed','unregistered-current-template','unregistered-current-template']);
    const invalid=await discoverCurrentCatalogue(f.source,paths,root,currentPath,rootEvidence('invalid'),currentCatalogueDeclaration(paths,currentPath,null),noLoad);
    assert.deepEqual(invalid.templates,[]);assert.deepEqual(invalid.diagnostics.map(d=>d.code),['invalid-current-catalogue']);
});

test('resolved catalogue replaces fallback and inspects all normal and initialise sources without reading resource contents',async()=>{
    const f=inventoryFixture();
    f.doc('.laoban/laoban.yaml',{name:'demo'});
    const prepared=await loadWorkspace(f.files,{findModuleFiles:async()=>value([]),readModuleDocument:async()=>assert.fail('no modules')},root,f.formats);
    if(isErrors(prepared))assert.fail(prepared.errors.join('; '));
    const file=(name:string,source:string):TemplateFile=>({source,sourceBase:root,sourcePath:name,target:name,ownership:'managed',inject:[]});
    const definition=(name:string,files:TemplateFile[],initial:TemplateFile[]=[]):TemplateDefinition=>({name,declaration:root+'/.laoban/'+name+'.yaml',files,initialise:[{whenMissing:'init',files:initial}]});
    const catalogue=(defs:TemplateDefinition[]):TemplateCatalog=>({definitions:new Map(defs.map(d=>[d.name,d])),effective:new Map()});
    f.put('ok','file');f.put('linked','symlink');f.put('later','file');f.put('fallback','file','{}');
    const templates=catalogue([definition('z',[file('external','/outside/secret'),file('ok',root+'/ok')]),
        definition('bad',[file('missing',root+'/missing'),file('linked',root+'/linked')],[file('later',root+'/later'),file('init-missing',root+'/init-missing')])]);
    const overrides=new Map([['alt',catalogue([definition('other',[])])]]);
    const loaded:LoadedWorkspace={...prepared.value,projects:[{...prepared.value.projects[0],templates,templateOverrides:overrides}]};
    f.reads.length=0;f.inspected.length=0;
    const result=await discoverCurrentCatalogue(f.source,paths,root,currentPath,rootEvidence('valid'),
        currentCatalogueDeclaration(paths,currentPath,{fallback:'../fallback'}),async()=>value(loaded));
    assert.equal(result.loadedWorkspace,loaded);assert.equal(result.currentComplete,true);
    assert.deepEqual(result.templates.map(t=>[t.name,t.state,t.sources]),[
        ['alt/other','valid',[]],['bad','invalid',['missing','linked','later','init-missing']],['z','valid',['external','ok']]
    ]);
    assert.deepEqual(result.diagnostics.map(d=>[d.code,d.path]),[
        ['external-current-template-source','.laoban/z.yaml'],['missing-current-template-source','missing'],
        ['missing-current-template-source','linked'],['missing-current-template-source','init-missing']
    ]);
    assert.ok(f.inspected.includes(root+'/later'));assert.ok(!f.inspected.includes('/outside/secret'));
    assert.deepEqual(f.reads,[root+'/fallback']);
});
